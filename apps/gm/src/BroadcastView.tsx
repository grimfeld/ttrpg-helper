// What players see: the Broadcast window, and the On-air monitor at a smaller size. A new take
// fades in while the ones before it fade out; Blackout fades to black; the 16:9 canvas
// letterboxes in any frame. It shows only what the Broadcast projection carries.
import {
  type BroadcastProjection,
  CROSSFADE_MS,
  fitRect,
  overlayRect,
  type ProjectedScene,
} from "@ttrpg-helper/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Props {
  readonly projection: BroadcastProjection | undefined;
}

const percent = (fraction: number) => `${String(fraction * 100)}%`;

export function BroadcastView({ projection }: Props) {
  const scene = projection?.scene ?? null;
  // The takes on the canvas, oldest first. `lead` is the one fading in or fully up; those
  // before it are fading out, and one after it is still loading its images, unseen.
  const [takes, setTakes] = useState<readonly ProjectedScene[]>([]);
  const [lead, setLead] = useState<number | null>(null);
  const [shown, setShown] = useState<ProjectedScene | null>(null);
  if (scene !== shown) {
    setShown(scene);
    setTakes(
      scene === null ? seen(takes, lead) : withScene(takes, lead, scene)
    );
  }

  // Once the crossfade is over, only its lead stays; nothing stays once the black that covers
  // an empty air has faded in.
  const offAir = scene === null;
  useEffect(() => {
    const timer = setTimeout(() => {
      if (offAir) {
        setTakes([]);
        setLead(null);
      } else {
        setTakes((current) => current.slice(leadIndex(current, lead)));
      }
    }, CROSSFADE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [offAir, lead]);

  const up = leadIndex(takes, lead);
  return (
    <div className="broadcast-frame">
      <div className="broadcast-canvas" data-testid="broadcast-canvas">
        {takes.map((take, index) => (
          <Take
            key={`take-${String(take.take)}`}
            scene={take}
            lead={lead}
            waiting={lead === null || index > up}
            onReady={setLead}
          />
        ))}
        {/* Black covers the picture on Blackout, and fades in when nothing is on air, so
            going off air is a fade to black, never a cut. */}
        <div
          className="blackout"
          data-on={
            projection?.blackout === true || scene === null ? "true" : "false"
          }
          style={{ transitionDuration: `${String(CROSSFADE_MS)}ms` }}
        />
      </div>
    </div>
  );
}

/** Where the lead take is; 0 when there is none, so nothing counts as before it. */
function leadIndex(
  takes: readonly ProjectedScene[],
  lead: number | null
): number {
  return Math.max(
    0,
    takes.findIndex(({ take }) => take === lead)
  );
}

/** The takes up to the lead: one that never got to fade in is dropped. */
function seen(
  takes: readonly ProjectedScene[],
  lead: number | null
): readonly ProjectedScene[] {
  return lead === null ? [] : takes.slice(0, leadIndex(takes, lead) + 1);
}

/** Puts a Scene on the canvas: an edit in its take's place, a new take after the lead. */
function withScene(
  takes: readonly ProjectedScene[],
  lead: number | null,
  scene: ProjectedScene
): readonly ProjectedScene[] {
  if (takes.some(({ take }) => take === scene.take))
    return takes.map((take) => (take.take === scene.take ? scene : take));
  return [...seen(takes, lead), scene];
}

const slots = (scene: ProjectedScene) => ({
  backgrounds: scene.backgrounds.map((background, index) => ({
    ...background,
    slot: `b${String(index)}:${background.url}`,
  })),
  overlays: scene.overlays.map((overlay, index) => ({
    ...overlay,
    slot: `o${String(index)}:${overlay.url}`,
  })),
});

function Take({
  scene,
  lead,
  waiting,
  onReady,
}: {
  readonly scene: ProjectedScene;
  readonly lead: number | null;
  readonly waiting: boolean;
  readonly onReady: (take: number) => void;
}) {
  const { take } = scene;
  const { backgrounds, overlays } = slots(scene);

  // The crossfade waits for the images, or the old picture would fade out to black first.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const settle = (slot: string) => {
    setSettled((current) => new Set(current).add(slot));
  };
  const ready = [...backgrounds, ...overlays].every(({ slot }) =>
    settled.has(slot)
  );
  useEffect(() => {
    if (waiting && ready) onReady(take);
  }, [waiting, ready, onReady, take]);

  // When the lead changes, every take on screen starts a fade in the same frame, from the
  // opacity it shows now. The opacities then add up to 1 all the way, even when an Activate
  // interrupts a crossfade, and the canvas adds the takes up (`plus-lighter`): no dip to black.
  const element = useRef<HTMLDivElement>(null);
  const fade = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    if (waiting || element.current === null) return;
    const from = Number(getComputedStyle(element.current).opacity);
    fade.current?.cancel();
    fade.current = element.current.animate(
      [{ opacity: from }, { opacity: take === lead ? 1 : 0 }],
      { duration: CROSSFADE_MS, easing: "ease-in-out", fill: "both" }
    );
  }, [waiting, lead, take]);

  return (
    <div className="take" ref={element}>
      {backgrounds.map(({ slot, url, fit }) => (
        <BroadcastImage
          key={slot}
          url={url}
          rect={(size) => fitRect(size, fit)}
          onSettled={() => {
            settle(slot);
          }}
        />
      ))}
      {overlays.map(({ slot, ...overlay }) => (
        <BroadcastImage
          key={slot}
          url={overlay.url}
          rect={(size) => overlayRect(overlay, size)}
          onSettled={() => {
            settle(slot);
          }}
        />
      ))}
      {scene.title !== "" && <p className="scene-title">{scene.title}</p>}
    </div>
  );
}

function BroadcastImage({
  url,
  rect,
  onSettled,
}: {
  readonly url: string;
  readonly rect: (size: { width: number; height: number }) => {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  /** The image has loaded, or won't. */
  readonly onSettled: () => void;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  // A missing image file is left out of what players see.
  if (failed) return null;
  const box = rect(size);
  return (
    <img
      className="broadcast-image"
      src={url}
      alt=""
      style={{
        left: percent(box.left),
        top: percent(box.top),
        width: percent(box.width),
        height: percent(box.height),
      }}
      onLoad={(event) => {
        setSize({
          width: event.currentTarget.naturalWidth,
          height: event.currentTarget.naturalHeight,
        });
        onSettled();
      }}
      onError={() => {
        setFailed(true);
        onSettled();
      }}
    />
  );
}
