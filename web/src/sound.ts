import back from "./sounds/back.mp3";
import barrier from "./sounds/barrier.mp3";
import change from "./sounds/change.mp3";
import fail from "./sounds/fail.mp3";
import finish from "./sounds/finish.mp3";
import good from "./sounds/good.mp3";
import tap from "./sounds/tap.mp3";
import tick from "./sounds/tick.mp3";

const FILES = { back, barrier, change, fail, finish, good, tap, tick };
export type Sound = keyof typeof FILES;

const KEY = "convoy.muted";
let muted = (() => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
})();
const players = new Map<Sound, HTMLAudioElement>();

export const isMuted = () => muted;

export function setMuted(m: boolean) {
  muted = m;
  if (m) players.forEach((a) => a.pause());
  try {
    localStorage.setItem(KEY, m ? "1" : "0");
  } catch {
    // Private windows may refuse storage. The choice still holds for this visit.
  }
}

/** Plays a short effect. Browsers only allow it after a click, which is when the guide starts. */
export function play(name: Sound) {
  if (muted) return;
  let a = players.get(name);
  if (!a) {
    a = new Audio(FILES[name]);
    a.volume = 0.45;
    players.set(name, a);
  }
  a.currentTime = 0;
  a.play().catch(() => {});
}
