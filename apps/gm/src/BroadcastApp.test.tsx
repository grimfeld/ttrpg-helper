import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  type BroadcastProjection,
  CROSSFADE_MS,
  IMAGE_WAIT_MS,
} from "@ttrpg-helper/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BroadcastApp } from "./BroadcastApp";
import { Root } from "./BroadcastRoot";
import type { BroadcastReceiver } from "./platform";
import { testPlatform } from "./testPlatform";

/** The latest fade of each take's element; jsdom has no Web Animations. */
interface Fade {
  readonly from: number;
  readonly to: number;
  readonly duration: number;
}
const fades = new Map<Element, Fade>();
let fadesStarted = 0;

beforeEach(() => {
  fades.clear();
  fadesStarted = 0;
  Element.prototype.animate = function (this: Element, keyframes, options) {
    const [first, last] = keyframes as Keyframe[];
    const { duration } = options as KeyframeAnimationOptions;
    fadesStarted += 1;
    fades.set(this, {
      from: Number(first?.opacity),
      to: Number(last?.opacity),
      duration: Number(duration),
    });
    return { cancel: () => undefined } as Animation;
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(Element.prototype, "animate");
});

function fakeReceiver() {
  let deliver: (payload: unknown) => void = () => undefined;
  const receiver: BroadcastReceiver & { readyCalls: number; escapes: number } =
    {
      readyCalls: 0,
      escapes: 0,
      onProjection(callback) {
        deliver = callback;
        return () => {
          deliver = () => undefined;
        };
      },
      ready() {
        receiver.readyCalls += 1;
      },
      escape() {
        receiver.escapes += 1;
      },
    };
  const send = (payload: unknown) => {
    act(() => {
      deliver(payload);
    });
  };
  return { receiver, send };
}

const onAir = (
  revision: number,
  take: number,
  title: string,
  blackout = false
): BroadcastProjection => ({
  revision,
  blackout,
  scene: {
    take,
    title,
    backgrounds: [{ url: `asset://${title}.png`, fit: "cover" }],
    overlays: [
      { url: "asset://token.png", position: { x: 0.5, y: 0.5 }, height: 0.3 },
    ],
  },
});

const canvas = () => screen.getByTestId("broadcast-canvas");
const takes = () => canvas().querySelectorAll<HTMLElement>(".take");

/** The take showing this Scene title. */
function take(title: string): HTMLElement {
  const found = screen.getByText(title).closest<HTMLElement>(".take");
  if (found === null) throw new Error(`no take ${title}`);
  return found;
}
const imagesOf = (title: string) => take(title).querySelectorAll("img");
/** Loads a new take's images, from the opacity the stylesheet starts it at. */
const arrive = (title: string) => {
  showAt(title, 0);
  loadImages(title);
};
const loadImages = (title: string) => {
  for (const image of imagesOf(title)) fireEvent.load(image);
};
const fadeOf = (title: string) => fades.get(take(title));
/** Plays a take having reached this opacity on screen. */
const showAt = (title: string, opacity: number) => {
  take(title).style.opacity = String(opacity);
};

describe("Broadcast window", () => {
  it("starts black, asks for what is on air, and has no controls", () => {
    const { receiver } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    expect(receiver.readyCalls).toBe(1);
    expect(canvas().querySelectorAll(".take")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("shows the projection's images and Scene title", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "Tavern"));
    expect(screen.getByText("Tavern")).toBeDefined();
    expect(canvas().querySelectorAll("img")).toHaveLength(2);
  });

  it("ignores a stale projection and anything that isn't one", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(5, 1, "Newer"));
    send(onAir(4, 2, "Older"));
    send({ revision: 9, scene: "nonsense" });
    expect(screen.getByText("Newer")).toBeDefined();
    expect(screen.queryByText("Older")).toBeNull();
  });

  it("fades the old take out while the new one fades in, over 600 ms", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    arrive("First");
    expect(fadeOf("First")).toEqual({ from: 0, to: 1, duration: 600 });
    showAt("First", 1);
    send(onAir(2, 2, "Second"));
    arrive("Second");
    expect(takes()).toHaveLength(2);
    expect(fadeOf("First")).toEqual({ from: 1, to: 0, duration: 600 });
    expect(fadeOf("Second")).toEqual({ from: 0, to: 1, duration: 600 });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(takes()).toHaveLength(1);
    expect(screen.queryByText("First")).toBeNull();
  });

  it("fades the old take out when the next Scene is empty", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    showAt("First", 1);
    send({
      revision: 2,
      blackout: false,
      scene: { take: 2, title: "", backgrounds: [], overlays: [] },
    });
    expect(fadeOf("First")).toEqual({ from: 1, to: 0, duration: 600 });
  });

  it("keeps the old take up until the new one's images have loaded or failed", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    send(onAir(2, 2, "Second"));
    act(() => {
      vi.advanceTimersByTime(IMAGE_WAIT_MS - 1);
    });
    const [background, token] = imagesOf("Second");
    if (background === undefined || token === undefined)
      throw new Error("no images");
    fireEvent.load(background);
    expect(fadeOf("First")?.to).toBe(1);
    expect(fadeOf("Second")).toBeUndefined();
    fireEvent.error(token);
    expect(fadeOf("First")?.to).toBe(0);
    expect(fadeOf("Second")?.to).toBe(1);
  });

  it("crossfades anyway when an image neither loads nor fails", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    send(onAir(2, 2, "Second"));
    act(() => {
      vi.advanceTimersByTime(IMAGE_WAIT_MS);
    });
    expect(fadeOf("First")?.to).toBe(0);
    expect(fadeOf("Second")?.to).toBe(1);
  });

  it("takes an image an edit hides off the outgoing takes too", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    const first = onAir(1, 1, "Same");
    send(first);
    loadImages("Same");
    const again = { ...first.scene, take: 2, title: "Again" };
    send({ ...first, revision: 2, scene: again });
    const shows = (url: string) =>
      canvas().querySelectorAll(`img[src="${url}"]`).length;
    expect(shows("asset://token.png")).toBe(2);
    send({ ...first, revision: 3, scene: { ...again, overlays: [] } });
    expect(shows("asset://token.png")).toBe(0);
    expect(shows("asset://Same.png")).toBe(2);
  });

  it("takes a hidden copy of an image and a cleared title off the outgoing takes", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    const token = {
      url: "asset://token.png",
      position: { x: 0.2, y: 0.5 },
      height: 0.3,
    };
    const scene = {
      take: 1,
      title: "Ambush",
      backgrounds: [],
      overlays: [token, { ...token, position: { x: 0.8, y: 0.5 } }],
    };
    send({ revision: 1, blackout: false, scene });
    loadImages("Ambush");
    send({ revision: 2, blackout: false, scene: { ...scene, take: 2 } });
    expect(canvas().querySelectorAll("img")).toHaveLength(4);
    send({
      revision: 3,
      blackout: false,
      scene: { ...scene, take: 2, title: "", overlays: [token] },
    });
    expect(takes()).toHaveLength(2);
    // Only the new take's remaining copy is left.
    expect(canvas().querySelectorAll("img")).toHaveLength(1);
    expect(screen.queryByText("Ambush")).toBeNull();
  });

  it("carries on from the opacities on screen on a second Activate mid-crossfade", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    arrive("First");
    showAt("First", 1);
    send(onAir(2, 2, "Second"));
    arrive("Second");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    showAt("First", 0.4);
    showAt("Second", 0.6);
    send(onAir(3, 3, "Third"));
    arrive("Third");
    // They restart together, so the opacities add up to 1 all the way.
    expect(fadeOf("First")).toEqual({ from: 0.4, to: 0, duration: 600 });
    expect(fadeOf("Second")).toEqual({ from: 0.6, to: 0, duration: 600 });
    expect(fadeOf("Third")).toEqual({ from: 0, to: 1, duration: 600 });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(takes()).toHaveLength(3);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(takes()).toHaveLength(1);
    expect(screen.getByText("Third")).toBeDefined();
  });

  it("drops a take that is replaced before its images loaded", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    send(onAir(2, 2, "Second"));
    send(onAir(3, 3, "Third"));
    expect(screen.queryByText("Second")).toBeNull();
    loadImages("Third");
    expect(fadeOf("First")?.to).toBe(0);
    expect(fadeOf("Third")?.to).toBe(1);
  });

  it("never shows a take whose images load after going off air", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    send(onAir(2, 2, "Second"));
    send({ revision: 3, blackout: false, scene: null });
    expect(screen.queryByText("Second")).toBeNull();
    expect(screen.getByText("First")).toBeDefined();
  });

  it("keeps the picture still under the fade to black, then lets it go", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "First"));
    loadImages("First");
    send({ revision: 2, blackout: false, scene: null });
    expect(fadeOf("First")?.to).toBe(1);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(takes()).toHaveLength(0);
  });

  it("finishes the fade to black before a Scene activated during it", () => {
    vi.useFakeTimers();
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    const black = () =>
      canvas().querySelector(".blackout")?.getAttribute("data-on");
    send(onAir(1, 1, "First"));
    loadImages("First");
    send({ revision: 2, blackout: false, scene: null });
    act(() => {
      vi.advanceTimersByTime(CROSSFADE_MS / 2);
    });
    send(onAir(3, 2, "Second"));
    loadImages("Second");
    expect(black()).toBe("true");
    expect(fadeOf("Second")).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(CROSSFADE_MS / 2);
    });
    expect(screen.queryByText("First")).toBeNull();
    expect(black()).toBe("false");
    expect(fadeOf("Second")?.to).toBe(1);
  });

  it("updates the picture in place for an edit within the same take", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "Before"));
    loadImages("Before");
    send(onAir(2, 1, "After"));
    loadImages("After");
    expect(takes()).toHaveLength(1);
    expect(screen.getByText("After")).toBeDefined();
    expect(fadesStarted).toBe(1);
  });

  it("fades to black on Blackout and back", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "Tavern", true));
    const blackout = canvas().querySelector<HTMLElement>(".blackout");
    expect(blackout?.dataset.on).toBe("true");
    expect(blackout?.style.transitionDuration).toBe("600ms");
    send(onAir(2, 1, "Tavern", false));
    expect(blackout?.dataset.on).toBe("false");
  });

  it("leaves out an image whose file is missing", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    send(onAir(1, 1, "Tavern"));
    const [first] = canvas().querySelectorAll("img");
    if (first === undefined) throw new Error("no image");
    Object.defineProperty(first, "naturalWidth", { value: 160 });
    Object.defineProperty(first, "naturalHeight", { value: 90 });
    fireEvent.load(first);
    expect(first.style.width).toBe("100%");
    fireEvent.error(first);
    expect(canvas().querySelectorAll("img")).toHaveLength(1);
  });

  it("fades to black when nothing is on air any more, even out of Blackout", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    const blackout = () =>
      canvas().querySelector<HTMLElement>(".blackout")?.dataset.on;
    expect(blackout()).toBe("true");
    send(onAir(1, 1, "Tavern", true));
    expect(blackout()).toBe("true");
    // Going home: nothing on air, Blackout cleared. The black stays over the old picture.
    send({ revision: 2, blackout: false, scene: null });
    expect(blackout()).toBe("true");
    send(onAir(3, 2, "Next"));
    expect(blackout()).toBe("false");
  });

  it("gives an image that replaces a failed one in the same slot a fresh start", () => {
    const { receiver, send } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    const twoBackgrounds = (
      revision: number,
      urls: string[]
    ): BroadcastProjection => ({
      revision,
      blackout: false,
      scene: {
        take: 1,
        title: "",
        backgrounds: urls.map((url) => ({ url, fit: "cover" })),
        overlays: [],
      },
    });
    send(twoBackgrounds(1, ["asset://gone.png", "asset://map.png"]));
    const [gone] = canvas().querySelectorAll("img");
    if (gone === undefined) throw new Error("no image");
    fireEvent.error(gone);
    expect(canvas().querySelectorAll("img")).toHaveLength(1);
    // The GM hides the missing one: map.png moves into its slot and must still show.
    send(twoBackgrounds(2, ["asset://map.png"]));
    expect(
      [...canvas().querySelectorAll("img")].map((img) =>
        img.getAttribute("src")
      )
    ).toEqual(["asset://map.png"]);
  });

  it("asks to leave fullscreen on Esc", () => {
    const { receiver } = fakeReceiver();
    render(<BroadcastApp receiver={receiver} />);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "a" });
    expect(receiver.escapes).toBe(1);
  });
});

describe("Root", () => {
  it("renders the Broadcast window for ?view=broadcast, the main window otherwise", async () => {
    const { receiver } = fakeReceiver();
    render(
      <Root
        search="?view=broadcast"
        platform={testPlatform()}
        receiver={receiver}
      />
    );
    expect(receiver.readyCalls).toBe(1);
    cleanup();
    render(<Root search="" platform={testPlatform()} receiver={receiver} />);
    expect(
      await screen.findByRole("button", { name: "New Campaign" })
    ).toBeDefined();
  });
});
