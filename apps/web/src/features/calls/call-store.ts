"use client";

import { create } from "zustand";
import type { VoiceModel } from "@ujima/api-schema";
import { SocketEventNames, type Call } from "@ujima/shared/browser";
import { subscribeWorkspaceLiveEvents } from "@/features/workspace/live-events";
import { ClientApiError } from "@/lib/client-api";
import { askOnCall, endCall, getCall, getCallSettings, placeCall, speechUrl, type CallTarget } from "./api";
import { SAMPLE_RATE, relaySound, type RelayedSound } from "./relayed-sound";

type Phase =
  /** The browser asks for the microphone. */
  | "permission"
  | "connecting"
  | "live"
  /** No microphone. */
  | "blocked"
  | "failed";

interface CallState {
  /** Absent without a call. */
  target?: CallTarget;
  phase: Phase;
  /** Why the call is blocked or failed. */
  problem?: string;
  centsPerMinute?: number;
  /** What the daemon knows about the call. */
  call?: Call;
  muted: boolean;
  /** Whether the chat stands next to the call. */
  chatOpen: boolean;
  /** The agent you hear now. In a channel also its words. */
  speaker?: { memberId: string; text?: string };
  /** No voice model is chosen yet: ask for one, or first for a provider that has some. Then call. */
  signIn?: { target: CallTarget; offers: VoiceModel[]; models: VoiceModel[] };
}

/** One call at a time. It is outside of the components, so it goes on when you open another page. */
export const useCall = create<CallState>(() => ({ phase: "connecting", muted: false, chatOpen: false }));

const POLL_MS = 3_000;
/** A pause between two words is not the end of the answer. */
const PAUSE_MS = 700;
const AUDIBLE = 0.012;

interface Line {
  peer?: RTCPeerConnection;
  microphone?: MediaStream;
  /** Plays the live voice, or the answers in a channel one by one. */
  player: HTMLAudioElement;
  sound: AudioContext;
  /** Plays the sound that goes through the daemon. */
  playback: AudioContext;
  /** Set when the sound goes through the daemon. */
  relay?: RelayedSound;
  yours?: AnalyserNode;
  theirs?: AnalyserNode;
  stops: (() => void)[];
}
let line: Line | undefined;
/** Texts to read aloud, and those that were taken from the call already. */
let waiting: Call["speech"] = [];
let taken = new Set<string>();

function loudness(analyser: AnalyserNode | undefined): number {
  if (!analyser) return 0;
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
}

/** How loud the agent is that you hear now, from 0 to 1. */
export const agentVoice = () => Math.min(1, loudness(line?.theirs) * 6);

/** Whether the words of an agent can come together with its voice, and how far the voice is. */
export const voiceProgress = () => ({ known: !!line?.relay, now: line?.relay?.progress() });

/** How loud you are now, from 0 to 1. */
export const yourVoice = () => (useCall.getState().muted ? 0 : Math.min(1, loudness(line?.yours) * 6));

function listenTo(sound: AudioContext, stream: MediaStream): AnalyserNode {
  const analyser = sound.createAnalyser();
  analyser.fftSize = 512;
  sound.createMediaStreamSource(stream).connect(analyser);
  return analyser;
}

function release(): void {
  const old = line;
  line = undefined;
  waiting = [];
  taken = new Set();
  if (!old) return;
  for (const stop of old.stops) stop();
  old.player.pause();
  old.player.srcObject = null;
  old.microphone?.getTracks().forEach((track) => track.stop());
  old.peer?.close();
  void old.sound.close();
  void old.playback.close();
}

const clear = () => useCall.setState({ target: undefined, call: undefined, problem: undefined, speaker: undefined, muted: false });

export function hangUp(): void {
  const { target, call } = useCall.getState();
  release();
  clear();
  if (target && call) void endCall(target.organizationId, call.id).catch(() => undefined);
}

export const showChat = (chatOpen: boolean) => useCall.setState({ chatOpen });

export function toggleMute(): void {
  const muted = !useCall.getState().muted;
  line?.microphone?.getAudioTracks().forEach((track) => {
    track.enabled = !muted;
  });
  useCall.setState({ muted });
}

/** You speak, so everybody else stops. */
function hush(): void {
  waiting = [];
  if (line?.relay) line.relay.hush();
  else if (!useCall.getState().call?.agentId) line?.player.pause();
  useCall.setState({ speaker: undefined });
}

export function askAgent(agentId: string): void {
  const { target, call } = useCall.getState();
  if (!target || !call) return;
  hush();
  void askOnCall(target.organizationId, call.id, agentId).catch(() => undefined);
}

function readNext(): void {
  const { target, call, speaker } = useCall.getState();
  const player = line?.player;
  if (!player || !target || !call || speaker) return;
  const next = waiting.shift();
  if (!next) return;
  useCall.setState({ speaker: next });
  const over = () => {
    if (useCall.getState().speaker !== next) return;
    useCall.setState({ speaker: undefined });
    readNext();
  };
  const url = speechUrl(target.organizationId, call.id, next.id);
  if (line?.relay) {
    void line.relay.read(url).then(over);
    return;
  }
  player.onended = over;
  player.onerror = over;
  player.src = url;
  player.play().catch(over);
}

function receive(call: Call): void {
  if (call.ended) {
    release();
    clear();
    return;
  }
  useCall.setState({ call });
  for (const item of call.speech) {
    if (taken.has(item.id)) continue;
    taken.add(item.id);
    waiting.push(item);
  }
  readNext();
}

/** Events can be lost, and some pages have no event stream. */
function follow(target: CallTarget, callId: string, stops: Line["stops"]): void {
  let news = 0;
  let failures = 0;
  stops.push(
    subscribeWorkspaceLiveEvents(({ event, payload }) => {
      const { call } = payload as { call?: Call };
      if (event !== SocketEventNames.callUpdated || call?.id !== callId) return;
      news += 1;
      receive(call);
    }),
  );
  const timer = setInterval(() => {
    const before = news;
    getCall(target.organizationId, callId).then(
      (call) => {
        failures = 0;
        if (before === news && useCall.getState().call?.id === callId) receive(call);
      },
      (error: unknown) => {
        if (useCall.getState().call?.id !== callId) return;
        failures += 1;
        // The daemon does not know this call any more, or you signed out.
        const gone = error instanceof ClientApiError && error.status < 500;
        if (gone || failures === 3) hangUp();
      },
    );
  }, POLL_MS);
  stops.push(() => clearInterval(timer));
}

/** The live voice sends no word of its own when it starts or stops, so listen to it. */
function watchVoice(current: Line, agentId: string): void {
  let heardAt = 0;
  const timer = setInterval(() => {
    if (loudness(current.theirs) > AUDIBLE) heardAt = Date.now();
    const speaks = Date.now() - heardAt < PAUSE_MS;
    if (speaks !== !!useCall.getState().speaker) useCall.setState({ speaker: speaks ? { memberId: agentId } : undefined });
  }, 100);
  current.stops.push(() => clearInterval(timer));
}

function iceGathered(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    // The addresses of this computer come at once. Do not wait for a slow network.
    setTimeout(resolve, 1_500);
    peer.addEventListener("icegatheringstatechange", () => peer.iceGatheringState === "complete" && resolve());
  });
}

function microphoneProblem(error: unknown): string {
  if (!navigator.mediaDevices) return "Your browser allows the microphone only on a safe page. Open Ujima on this computer, or with https.";
  if (error instanceof DOMException && error.name === "NotFoundError") return "This computer has no microphone. Connect one and try again.";
  if (error instanceof DOMException && error.name === "NotReadableError") return "Another app uses the microphone. Close that app and try again.";
  return "Your browser blocks the microphone. Press the icon next to the address, allow the microphone and try again.";
}

const microphoneIsAllowed = async () => {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted";
  } catch {
    // Not every browser says it.
    return false;
  }
};

/** Connects the browser to the provider itself. */
async function openPeer(
  current: Line,
  microphone: MediaStream,
  onVoice: (voice: MediaStream) => void,
  onHush: () => void,
): Promise<RTCPeerConnection> {
  const peer = new RTCPeerConnection();
  current.peer = peer;
  for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
  peer.ontrack = ({ streams: [voice] }) => voice && onVoice(voice);
  peer.createDataChannel("oai-events").onmessage = ({ data }) => {
    if (String(data).includes('"input_audio_buffer.speech_started"')) onHush();
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "failed" && line === current) hangUp();
  };
  await peer.setLocalDescription();
  await iceGathered(peer);
  return peer;
}

export async function startCall(target: CallTarget): Promise<void> {
  hangUp();
  // Made at the press of the button, or the browser keeps them silent.
  const current: Line = {
    player: new Audio(),
    sound: new AudioContext(),
    playback: new AudioContext({ sampleRate: SAMPLE_RATE }),
    stops: [],
  };
  line = current;
  void current.sound.resume();
  // On a phone the chat would cover the call.
  showChat(window.matchMedia("(min-width: 48rem)").matches);
  const over = () => line !== current;
  const fail = (phase: "blocked" | "failed", problem: string) => {
    if (over()) return;
    release();
    useCall.setState({ target, phase, problem });
  };

  let callId: string | undefined;
  try {
    const { current: usual, models, offers } = await getCallSettings(target.organizationId);
    const { tryModel } = target;
    const model = tryModel ? models.find(({ provider, model }) => provider === tryModel.provider && model === tryModel.model) : usual;
    if (over()) return;
    if (!model) {
      release();
      useCall.setState({ signIn: { target, offers, models } });
      return;
    }
    const allowed = await microphoneIsAllowed();
    if (over()) return;
    useCall.setState({ target, phase: allowed ? "connecting" : "permission", problem: undefined, centsPerMinute: model.centsPerMinute });

    // The daemon can connect while the browser opens the microphone.
    const early = model.relayed && allowed ? placeCall(target) : undefined;
    const drop = () => void early?.then(({ call }) => endCall(target.organizationId, call.id)).catch(() => undefined);
    early?.catch(() => undefined);
    let microphone: MediaStream;
    try {
      microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      drop();
      fail("blocked", microphoneProblem(error));
      return;
    }
    if (over()) {
      drop();
      microphone.getTracks().forEach((track) => track.stop());
      return;
    }
    useCall.setState({ phase: "connecting" });
    current.microphone = microphone;
    current.yours = listenTo(current.sound, microphone);

    for (const track of microphone.getAudioTracks()) track.onended = hangUp;
    const watch = (voice: AnalyserNode) => {
      current.theirs = voice;
      if (target.agentId) watchVoice(current, target.agentId);
    };
    const hear = (voice: MediaStream) => {
      if (over()) return;
      current.player.srcObject = voice;
      void current.player.play().catch(() => undefined);
      watch(listenTo(current.sound, voice));
    };
    const onHush = () => {
      if (!target.agentId && !over()) hush();
    };
    const peer = model.relayed ? undefined : await openPeer(current, microphone, (voice) => target.agentId && hear(voice), onHush);
    if (over()) return;

    const { call, answer } = await (early ?? placeCall(target, peer?.localDescription?.sdp));
    callId = call.id;
    const late = () => {
      if (over()) void endCall(target.organizationId, call.id).catch(() => undefined);
      return over();
    };
    if (late()) return;
    if (peer) await peer.setRemoteDescription({ type: "answer", sdp: answer ?? "" });
    else {
      const relay = await relaySound({ organizationId: target.organizationId, callId, microphone, sound: current.sound, playback: current.playback, onHush });
      if (late()) {
        relay.stop();
        return;
      }
      current.relay = relay;
      current.stops.push(relay.stop);
      watch(relay.voice);
    }
    if (peer && !target.agentId) {
      // The answers of a channel are files, one after the other.
      const files = current.sound.createAnalyser();
      current.sound.createMediaElementSource(current.player).connect(files).connect(current.sound.destination);
      watch(files);
    }
    useCall.setState({ phase: "live", call });
    follow(target, callId, current.stops);
    window.addEventListener("pagehide", hangUp);
    current.stops.push(() => window.removeEventListener("pagehide", hangUp));
  } catch (error) {
    if (callId) void endCall(target.organizationId, callId).catch(() => undefined);
    fail("failed", error instanceof ClientApiError ? error.message : "The connection did not work. Try again.");
  }
}
