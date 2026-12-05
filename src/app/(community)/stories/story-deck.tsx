"use client";

import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import styles from "../engagement.module.css";

export function StoryDeck({ children }: { children: ReactNode }) {
  const stories = Children.toArray(children);
  const viewport = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    const region = viewport.current;
    if (!region) return;
    const update = () => {
      const slides = Array.from(region.children) as HTMLElement[];
      const visible = slides.findIndex(slide => slide.offsetTop + slide.offsetHeight > region.scrollTop + region.clientHeight / 2);
      setCurrent(visible < 0 ? slides.length - 1 : visible);
    };
    region.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(region);
    update();
    return () => { region.removeEventListener("scroll", update); resize.disconnect(); };
  }, []);

  function go(index: number) {
    const region = viewport.current;
    const slide = region?.children.item(index);
    if (!region || !(slide instanceof HTMLElement)) return;
    region.scrollTo({ top: slide.offsetTop, behavior: "instant" });
    (slide.querySelector("h2") ?? slide).focus({ preventScroll: true });
    setCurrent(index);
  }

  return <section aria-label="Story reader">
    <div className={styles.deckTools}>
      <button type="button" className={styles.button} disabled={current === 0} onClick={() => go(current - 1)}>Previous</button>
      <span className={styles.label}>{current + 1} of {stories.length}</span>
      <button type="button" className={styles.button} disabled={current >= stories.length - 1} onClick={() => go(current + 1)}>Next</button>
    </div>
    <div
      ref={viewport} className={styles.viewport} aria-label="Stories" role="region" tabIndex={0}
      aria-keyshortcuts="ArrowUp ArrowDown"
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            !(event.target instanceof HTMLElement) ||
            event.target.closest("a,button,input,textarea,select,dialog,[contenteditable]")) return;
        const increment = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!increment || current + increment < 0 || current + increment >= stories.length) return;
        event.preventDefault();
        go(current + increment);
      }}
    >
      {stories.map((story, index) => <div className={styles.slide} tabIndex={-1} key={index}>{story}</div>)}
    </div>
  </section>;
}
