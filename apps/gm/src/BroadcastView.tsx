// What players see: the Broadcast window, and the On-air monitor at a smaller size. A new take
// fades in while the ones before it fade out; Blackout fades to black; the 16:9 canvas
// letterboxes in any frame. It shows only what the Broadcast projection carries.
import {
  type BroadcastProjection,
  CROSSFADE_MS,
  fitRect,
  IMAGE_WAIT_MS,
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
  // Going off air fades to black over what was on air. A Scene activated during that fade
  // waits for it to end, or the black would lift off the old picture.
  const [leaving, setLeaving] = useState(false);
  if (scene !== shown) {
    setShown(scene);
    if (scene === null) setLeaving(lead !== null);
    setTakes(
      scene === null ? seen(takes, lead) : withScene(takes, lead, scene)
    );
  }

  // Once the crossfade is over, only its lead stays. Once the fade to black is over, the lead
  // goes too, and only a Scene activated since is left.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (leaving) {
        setTakes((current) => current.slice(leadIndex(current, lead) + 1));
        setLead(null);
        setLeaving(false);
      } else {
        setTakes((current) => current.slice(leadIndex(current, lead)));
      }
    }, CROSSFADE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [leaving, lead]);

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
            held={leaving}
            onReady={setLead}
          />
        ))}
        {/* Black covers the picture on Blackout, and fades in when nothing is on air, so
            going off air is a fade to black, never a cut. */}
        <div
          className="blackout"
          data-on={
            projection?.blackout === true || scene === null || leaving
              ? "true"
              : "false"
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

/**
 * Puts a Scene on the canvas: an edit in its take's place, a new take after the lead. What
 * the edit hides goes from the other takes too: the same Scene may still be fading out there.
 */
function withScene(
  takes: readonly ProjectedScene[],
  lead: number | null,
  scene: ProjectedScene
): readonly ProjectedScene[] {
  const before = takes.find(({ take }) => take === scene.take);
  if (before === undefined) return [...seen(takes, lead), scene];
  const backgrounds = hidden(before.backgrounds, scene.backgrounds);
  const overlays = hidden(before.overlays, scene.overlays);
  return takes.map((take) =>
    take === before
      ? scene
      : {
          ...take,
          title:
            take.title === before.title && before.title !== scene.title
              ? ""
              : take.title,
          backgrounds: take.backgrounds.filter(
            ({ url }) => !backgrounds.has(url)
          ),
          overlays: take.overlays.filter(({ url }) => !overlays.has(url)),
        }
  );
}

/** The images an edit took away, or left fewer copies of. */
function hidden(
  before: readonly { readonly url: string }[],
  after: readonly { readonly url: string }[]
): ReadonlySet<string> {
  const copies = (images: typeof before, of: string) =>
    images.filter(({ url }) => url === of).length;
  return new Set(
    before
      .map(({ url }) => url)
      .filter((url) => copies(after, url) < copies(before, url))
  );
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
  held,
  onReady,
}: {
  readonly scene: ProjectedScene;
  readonly lead: number | null;
  readonly waiting: boolean;
  /** Not to fade in yet: what was on air is still fading to black. */
  readonly held: boolean;
  readonly onReady: (take: number) => void;
}) {
  const { take } = scene;
  const { backgrounds, overlays } = slots(scene);

  // The crossfade waits for the images, or the old picture would fade out to black first. It
  // doesn't wait for ever: an image that never answers can't hold the old Scene on air.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const settle = (slot: string) => {
    setSettled((current) => new Set(current).add(slot));
  };
  const ready = [...backgrounds, ...overlays].every(({ slot }) =>
    settled.has(slot)
  );
  useEffect(() => {
    if (!waiting || held) return;
    if (ready) {
      onReady(take);
      return;
    }
    const timer = setTimeout(() => {
      onReady(take);
    }, IMAGE_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, held, ready, onReady, take]);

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
