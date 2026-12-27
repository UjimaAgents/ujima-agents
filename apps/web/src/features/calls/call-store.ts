"use client";

import { create } from "zustand";
import type { VoiceModel } from "@ujima/api-schema";
import { SocketEventNames, type Call } from "@ujima/shared/browser";
import { subscribeWorkspaceLiveEvents } from "@/features/workspace/live-events";
import { ClientApiError } from "@/lib/client-api";
import { askOnCall, endCall, getCall, getCallSettings, placeCall, speechUrl, type CallTarget } from "./api";
import { SAMPLE_RATE, relaySound, type RelayedSound } from "./relayed-sound";
import { priceWords } from "./words";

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
  /** The price of a minute, for people. */
  price?: string;
  /** What the daemon knows about the call. */
  call?: Call;
  muted: boolean;
  microphoneId?: string;
  reconnecting?: boolean;
  audioBlocked?: boolean;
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
  endRemote?: () => void;
  reconnectTimer?: ReturnType<typeof setTimeout>;
}
let line: Line | undefined;
/** Texts to read aloud, and those that were taken from the call already. */
let waiting: Call["speech"] = [];
let taken = new Set<string>();

const meters = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();

function loudness(analyser: AnalyserNode | undefined): number {
  if (!analyser) return 0;
  let samples = meters.get(analyser);
  if (!samples || samples.length !== analyser.fftSize) {
    samples = new Float32Array(analyser.fftSize);
    meters.set(analyser, samples);
  }
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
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

function release(endRemote = true): void {
  const old = line;
  line = undefined;
  waiting = [];
  taken = new Set();
  if (!old) return;
  if (endRemote) old.endRemote?.();
  clearTimeout(old.reconnectTimer);
  for (const stop of old.stops) stop();
  old.player.onended = old.player.onerror = null;
  old.player.pause();
  old.player.srcObject = null;
  old.player.removeAttribute("src");
  old.player.load();
  old.microphone?.getTracks().forEach((track) => {
    track.onended = null;
    track.stop();
  });
  old.peer?.close();
  old.sound.onstatechange = old.playback.onstatechange = null;
  void old.sound.close();
  void old.playback.close();
}

const idle = {
  target: undefined, call: undefined, problem: undefined, speaker: undefined, muted: false,
  price: undefined, reconnecting: false, audioBlocked: false, microphoneId: undefined,
};

export function hangUp(): void {
  release();
  useCall.setState(idle);
}

function fail(current: Line, problem: string, phase: Phase = "failed") {
  if (line !== current) return;
  const { target } = useCall.getState();
  release();
  useCall.setState({ ...idle, target, phase, problem });
}

function connection(current: Line, connected: boolean) {
  if (line !== current) return;
  if (!connected && !current.reconnectTimer) {
    current.reconnectTimer = setTimeout(() => fail(current, "Audio disconnected. Try calling again."), 15_000);
  } else if (connected) {
    clearTimeout(current.reconnectTimer);
    current.reconnectTimer = undefined;
  }
  useCall.setState({ reconnecting: !connected });
}

export async function resumeAudio() {
  const current = line;
  if (!current) return;
  try {
    const { player, sound, playback } = current;
    await Promise.all([sound.resume(), playback.resume(), player.srcObject || player.src ? player.play() : undefined]);
    if (line === current) useCall.setState({ audioBlocked: false });
  } catch {
    if (line === current) useCall.setState({ audioBlocked: true });
  }
}

export const showChat = (chatOpen: boolean) => useCall.setState({ chatOpen });

function attachMicrophone(current: Line, stream: MediaStream) {
  const track = stream.getAudioTracks()[0];
  track.enabled = !useCall.getState().muted;
  track.onended = () => {
    if (current.microphone === stream) fail(current, "Microphone disconnected. Connect a microphone and try again.", "blocked");
  };
  current.microphone = stream;
  current.yours = listenTo(current.sound, stream);
  useCall.setState({ microphoneId: track.getSettings().deviceId });
}

const openMicrophone = (id?: string) => navigator.mediaDevices.getUserMedia({
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(id && { deviceId: { exact: id } }) },
});

/** Keep the original microphone until the replacement is ready, including when permission is denied. */
export async function switchMicrophone(id: string) {
  const current = line;
  const previous = current?.microphone;
  if (!current || !previous) return;
  const next = await openMicrophone(id);
  try {
    if (line !== current) return;
    const track = next.getAudioTracks()[0];
    // Keep the replacement silent until the handoff has finished.
    track.enabled = false;
    const sender = current.peer?.getSenders().find((item) => item.track?.kind === "audio");
    if (sender) await sender.replaceTrack(track);
    if (line !== current) return;
    current.relay?.setMicrophone(next);
    attachMicrophone(current, next);
    previous.getTracks().forEach((item) => item.stop());
  } finally {
    if (current.microphone !== next) next.getTracks().forEach((item) => item.stop());
  }
}

export function toggleMute(): void {
  const muted = !useCall.getState().muted;
  line?.microphone?.getAudioTracks().forEach((track) => {
    track.enabled = !muted;
  });
  line?.relay?.resetInput();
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
  player.play().catch((error: unknown) => {
    if (line?.player !== player || useCall.getState().speaker !== next) return;
    if (error instanceof DOMException && error.name === "NotAllowedError") useCall.setState({ audioBlocked: true });
    else over();
  });
}

function receive(call: Call): void {
  if (call.ended) {
    const { target } = useCall.getState();
    release(false);
    useCall.setState(call.ended.problem ? { ...idle, target, phase: "failed", problem: call.ended.problem } : idle);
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
function follow(target: CallTarget, callId: string, current: Line): void {
  const { stops } = current;
  let polling = false;
  let news = 0;
  let failures = 0;
  stops.push(
    subscribeWorkspaceLiveEvents(({ event, payload }) => {
      const { call } = payload as { call?: Call };
      if (line !== current || event !== SocketEventNames.callUpdated || call?.id !== callId) return;
      failures = 0;
      news += 1;
      receive(call);
    }),
  );
  const timer = setInterval(() => {
    if (polling) return;
    polling = true;
    const before = news;
    getCall(target.organizationId, callId).then(
      (call) => {
        failures = 0;
        if (before === news && useCall.getState().call?.id === callId) receive(call);
      },
      (error: unknown) => {
        if (before !== news || line !== current) return;
        failures += 1;
        // The daemon does not know this call any more, or you signed out.
        const gone = error instanceof ClientApiError && error.status < 500;
        if (gone || failures === 3) fail(current, "The call disconnected. Try calling again.");
      },
    ).finally(() => { polling = false; });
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
    if (peer.connectionState === "failed") fail(current, "The voice connection failed. Try calling again.");
    if (peer.connectionState === "disconnected") connection(current, false);
    if (peer.connectionState === "connected") connection(current, true);
  };
  await peer.setLocalDescription();
  await iceGathered(peer);
  return peer;
}

// Hover, keyboard focus and the click can all share the same lookup. Never cache a pricing or provider change.
const lookups = new Map<string, ReturnType<typeof getCallSettings>>();
export function prepareCall(organizationId: string) {
  const pending = lookups.get(organizationId);
  if (pending) return pending;
  const request = getCallSettings(organizationId, true).finally(() => lookups.delete(organizationId));
  lookups.set(organizationId, request);
  return request;
}

export async function startCall(target: CallTarget): Promise<void> {
  hangUp();
  useCall.setState({ target, phase: "connecting", chatOpen: window.matchMedia("(min-width: 48rem)").matches });

  // Create audio while the user gesture still counts. The call can be cancelled from this point on.
  let sound: AudioContext | undefined;
  let current: Line;
  try {
    sound = new AudioContext();
    current = { player: new Audio(), sound, playback: new AudioContext({ sampleRate: SAMPLE_RATE }), stops: [] };
  } catch {
    void sound?.close();
    useCall.setState({ phase: "failed", problem: "This browser could not start audio. Check your sound settings and try again." });
    return;
  }
  line = current;
  const checkAudio = () => {
    if (line === current && (current.sound.state === "suspended" || current.playback.state === "suspended")) {
      useCall.setState({ audioBlocked: true });
    }
  };
  current.sound.onstatechange = current.playback.onstatechange = checkAudio;
  void resumeAudio();
  const over = () => line !== current;
  window.addEventListener("pagehide", hangUp);
  current.stops.push(() => window.removeEventListener("pagehide", hangUp));
  try {
    const [{ current: usual, models, offers }, allowed] = await Promise.all([target.tryModel ? getCallSettings(target.organizationId) : prepareCall(target.organizationId), microphoneIsAllowed()]);
    if (over()) return;
    const { tryModel } = target;
    const model = tryModel ? models.find(({ provider, model }) => provider === tryModel.provider && model === tryModel.model) : usual;
    if (!model) {
      release();
      useCall.setState({ ...idle, signIn: { target, offers, models } });
      return;
    }
    useCall.setState({ phase: allowed ? "connecting" : "permission", price: priceWords(model) });
    let microphone: MediaStream;
    try {
      microphone = await openMicrophone();
    } catch (error) {
      fail(current, microphoneProblem(error), "blocked");
      return;
    }
    if (over()) {
      microphone.getTracks().forEach((track) => track.stop());
      return;
    }
    attachMicrophone(current, microphone);
    useCall.setState({ phase: "connecting" });
    const timeout = setTimeout(() => fail(current, "The call took too long to connect. Try again."), 30_000);
    current.stops.push(() => clearTimeout(timeout));

    const watch = (voice: AnalyserNode) => {
      current.theirs = voice;
      if (target.agentId) watchVoice(current, target.agentId);
    };
    const hear = (voice: MediaStream) => {
      if (over() || !target.agentId) return;
      current.player.srcObject = voice;
      void resumeAudio();
      watch(listenTo(current.sound, voice));
    };
    const onHush = () => {
      if (!target.agentId && !over()) hush();
    };
    const peer = model.relayed ? undefined : await openPeer(current, microphone, hear, onHush);
    if (over()) return;

    // Never start a metered session while the microphone is unavailable. A late answer still needs hanging up.
    const pending = placeCall(target, peer?.localDescription?.sdp);
    current.endRemote = () => void pending.then(({ call }) => endCall(target.organizationId, call.id)).catch(() => undefined);
    const { call, answer } = await pending;
    if (over()) return;
    if (peer) {
      await peer.setRemoteDescription({ type: "answer", sdp: answer ?? "" });
      if (over()) return;
      if (!target.agentId) {
        const files = current.sound.createAnalyser();
        current.sound.createMediaElementSource(current.player).connect(files).connect(current.sound.destination);
        watch(files);
      }
    } else {
      const relay = await relaySound({
        organizationId: target.organizationId, callId: call.id, microphone, sound: current.sound, playback: current.playback,
        onHush, onConnection: (connected) => connection(current, connected),
      });
      if (over()) {
        relay.stop();
        return;
      }
      current.relay = relay;
      current.stops.push(relay.stop);
      watch(relay.voice);
    }
    clearTimeout(timeout);
    useCall.setState({ phase: "live" });
    follow(target, call.id, current);
    receive(call);
  } catch (error) {
    fail(current, error instanceof ClientApiError ? error.message : "The connection did not work. Try again.");
  }
}
