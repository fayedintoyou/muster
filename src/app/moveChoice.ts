import type { KeyboardEvent } from 'react';

// Roving focus for single-choice groups. Activate through the same path as a tap.
export function moveChoice(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget, target } = event;
  if (event.altKey || event.metaKey || event.ctrlKey) return;
  const items = [...currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
  const i = items.findIndex((item) => item === target);
  if (i < 0) return;
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
    : key === 'ArrowRight' || key === 'ArrowDown' ? (i + 1) % items.length
    : key === 'ArrowLeft' || key === 'ArrowUp' ? (i + items.length - 1) % items.length : -1;
  if (next < 0) return;
  event.preventDefault();
  items[next].focus();
  items[next].click();
}
