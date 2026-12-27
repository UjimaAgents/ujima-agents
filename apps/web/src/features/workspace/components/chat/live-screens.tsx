"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronsUpDown, Pause, ZoomIn, ZoomOut } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { clientFetchJson } from "@/lib/client-api";
import { ComputerAccessDialog, readAccess } from "./computer-access-dialog";

/** One app window that the agent uses, as GET /runs/:runId/screens gives it. */
interface ComputerScreen {
  app: string;
  /** Base64 JPEG. */
  image: string;
  width: number;
  height: number;
  /** The place is a part of the picture, 0 to 1. `count` grows with each action. */
  pointer?: { x: number; y: number; act: "look" | "press" | "double" | "hover" | "type" | "drag" | "scroll"; count: number };
}

const imageUrl = (screen: ComputerScreen) => `data:image/jpeg;base64,${screen.image}`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Decoded before it shows, so the picture does not flicker. */
async function decode(screen: ComputerScreen) {
  const image = new Image();
  image.src = imageUrl(screen);
  await image.decode();
}

/** Asks for the next pictures only when the last ones are there. `blocked`: macOS lets Ujima take none. */
function useScreens(runId: string, organizationId: string): { screens: ComputerScreen[]; blocked: boolean } {
  const [screens, setScreens] = useState<ComputerScreen[]>([]);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let previous: ComputerScreen[] = [];
    const load = async () => {
      const { screens } = await clientFetchJson<{ screens: ComputerScreen[] }>(
        `/api/runs/${encodeURIComponent(runId)}/screens?organizationId=${encodeURIComponent(organizationId)}`,
        { signal, cache: "no-store" },
      );
      const decoded = await Promise.all(screens.map(async (screen, index) => {
        if (!screen.width || !screen.height) return;
        const last = previous[index];
        if (last?.app === screen.app && last.image === screen.image) {
          return last.pointer?.count === screen.pointer?.count && last.width === screen.width && last.height === screen.height ? last : screen;
        }
        // A bad frame in one app should not take down the other previews.
        return decode(screen).then(() => screen, () => undefined);
      }));
      const ready = decoded.filter((screen) => screen !== undefined);
      if (ready.length !== previous.length || ready.some((screen, index) => screen !== previous[index])) previous = ready;
      return previous;
    };
    const run = async () => {
      let misses = 0;
      while (!signal.aborted) {
        if (document.hidden) {
          await new Promise((shown) => document.addEventListener("visibilitychange", shown, { once: true, signal }));
          continue;
        }
        const next = await load().catch(() => []);
        if (signal.aborted) return;
        misses = next.length ? 0 : misses + 1;
        // One miss keeps the last picture. After two it is no longer live.
        if (misses !== 1) setScreens(next);
        if (next.length) setBlocked(false);
        // An app that has just opened has no picture yet, so it does not ask at once.
        if (misses === 3) {
          const access = await readAccess(organizationId);
          if (!signal.aborted) setBlocked(!!access?.available && !access.pictures);
        }
        await wait(misses ? Math.min(1000, 250 * misses) : 150);
      }
    };
    void run();
    return () => abort.abort();
  }, [runId, organizationId]);
  return { screens, blocked };
}

/** What the agent sees of the apps it uses, with its mouse. Nothing shows before the first picture. */
export function LiveScreens({ runId, organizationId, name, onPause }: { runId: string; organizationId: string; name: string; onPause?: (id: string) => void }) {
  const { screens, blocked } = useScreens(runId, organizationId);
  const [asking, setAsking] = useState(false);
  const close = useCallback(() => setAsking(false), []);
  if (blocked) {
    return (
      <div className="mt-1 flex max-w-full flex-wrap items-center gap-2.5 rounded-group border border-line bg-card px-3.5 py-2">
        <span className="text-sub">To watch {name} here, let Ujima see the app.</span>
        <Button size="xs" onClick={() => setAsking(true)}>
          Switch on
        </Button>
        {asking ? <ComputerAccessDialog organizationId={organizationId} agent={{ name }} onClose={close} onGranted={close} /> : null}
      </div>
    );
  }
  if (screens.length === 0) return null;
  return (
    <div className="mt-1 flex max-w-full flex-wrap items-start gap-2">
      {screens.map((screen) => (
        <ScreenCard key={screen.app} screen={screen} name={name} small={screens.length > 1} pause={onPause && (() => onPause(runId))} />
      ))}
    </div>
  );
}

function ScreenCard({ screen, name, small, pause }: { screen: ComputerScreen; name: string; small: boolean; pause?: () => void }) {
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setZoom(false);
  }, []);
  const { x = 0.5, y = 0.5, count } = screen.pointer ?? {};
  // Follow each new action at 2×. Between actions the viewer can scroll freely.
  useEffect(() => {
    const box = viewport.current;
    if (!zoom || !box) return;
    box.scrollTo(box.scrollWidth * x - box.clientWidth / 2, box.scrollHeight * y - box.clientHeight / 2);
  }, [zoom, x, y, count]);
  const label = `Live picture of ${screen.app}`;
  const ratio = screen.width / screen.height;
  return (
    <>
      <button
        type="button"
        aria-label={label}
        onClick={() => setOpen(true)}
        className="max-w-full animate-in overflow-hidden rounded-group border border-line bg-card text-left"
        // A tall window gets narrower, so that it does not fill the chat.
        style={{ width: `min(${small ? 14.75 : 30}rem, ${(small ? 12 : 22) * ratio}rem)` }}
      >
        <span className="flex items-center gap-1.5 px-3.5 py-1.5 text-label">
          <span className="size-1.75 shrink-0 rounded-full bg-accent motion-safe:animate-pulse" />
          <span className="font-bold text-ink">Live</span>
          <span className="min-w-0 truncate text-mute">{screen.app}</span>
        </span>
        <Picture screen={screen} name={name} />
      </button>
      <Modal
        isOpen={open}
        onClose={close}
        title={screen.app}
        contentClassName="max-w-5xl"
        actions={
          <>
            <IconButton label={zoom ? "Fit window" : "Zoom in"} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
              {zoom ? <ZoomOut /> : <ZoomIn />}
            </IconButton>
            {pause ? (
              <Button size="sm" kind="soft" aria-label={`Pause ${name}`} onClick={() => { pause(); close(); }}>
                <Pause /> Pause
              </Button>
            ) : null}
          </>
        }
      >
        <div ref={viewport} role="img" aria-label={label} className="mx-auto max-h-[calc(100dvh-9rem)] overflow-auto rounded-field border border-line" style={{ width: `min(100%, (100dvh - 9rem) * ${ratio})` }}>
          <div className={zoom ? "w-[200%]" : "w-full"}>
            <Picture screen={screen} name={name} />
          </div>
        </div>
      </Modal>
    </>
  );
}

function Picture({ screen, name }: { screen: ComputerScreen; name: string }) {
  return (
    <span className="@container relative block overflow-hidden bg-fill" style={{ aspectRatio: `${screen.width} / ${screen.height}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={imageUrl(screen)} alt="" decoding="sync" draggable={false} className="absolute inset-0 size-full" />
      {screen.pointer ? <Mouse {...screen.pointer} name={name} /> : null}
    </span>
  );
}

/** The mouse of the agent. The person's own mouse never moves, so this one is drawn. */
function Mouse({ x, y, act, count, name }: NonNullable<ComputerScreen["pointer"]> & { name: string }) {
  const ring = useRef<HTMLSpanElement>(null);
  const lastCount = useRef(count);
  useEffect(() => {
    if (count === lastCount.current) return;
    lastCount.current = count;
    if (act !== "press" && act !== "double" && act !== "drag") return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const times = act === "double" ? 2 : 1;
    ring.current?.animate(
      [{ opacity: 0, scale: calm ? 1 : 0.2 }, { opacity: 1, offset: 0.3 }, { opacity: 0, scale: 1 }],
      // It starts when the mouse arrives.
      { duration: 500 / times, iterations: times, delay: calm ? 0 : 300 },
    );
  }, [act, count]);

  return (
    <span
      aria-hidden="true"
      className="absolute transition-[left,top] duration-350 ease-out motion-reduce:transition-none"
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
    >
      <span ref={ring} className="absolute -top-4.5 -left-4.5 size-9 rounded-full border-2 border-accent bg-accent/30 opacity-0" />
      {/* The tip is the place. Thick white lines below thin violet ones make the round border. */}
      <svg viewBox="-3 -3 28 28" className="absolute -top-[3px] -left-[3px] size-7 max-w-none drop-shadow-sm" strokeLinejoin="round">
        {["fill-white stroke-white stroke-5", "fill-accent stroke-accent stroke-2"].map((color) => (
          <path key={color} d="M1 1 21 8.7 12.2 12.2 8.7 21Z" className={color} />
        ))}
      </svg>
      {/* On the side with more room, and never wider than that side. */}
      <span
        className={`absolute flex h-5 max-w-[calc(50cqw-1.5rem)] items-center gap-1 rounded-full border border-white bg-accent px-2 text-[11px] font-bold whitespace-nowrap text-white shadow-sm ${
          x > 0.5 ? "right-1.5" : "left-5"
        } ${y > 0.8 ? "bottom-1" : "top-4"}`}
      >
        <span className="min-w-0 truncate">{name}</span>
        <Sign key={count} act={act} />
      </span>
    </span>
  );
}

/** Shows for a moment that the agent types or scrolls. */
function Sign({ act }: { act: NonNullable<ComputerScreen["pointer"]>["act"] }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), 2500);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  if (act === "scroll") return <ChevronsUpDown className="size-3 shrink-0" />;
  if (act !== "type") return null;
  return ["[animation-delay:-0.3s]", "[animation-delay:-0.15s]", ""].map((delay) => (
    <span key={delay} className={`size-1 shrink-0 rounded-full bg-white motion-safe:animate-bounce ${delay}`} />
  ));
}
