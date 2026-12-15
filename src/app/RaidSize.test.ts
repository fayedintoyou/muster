import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RaidSize } from './RaidSize';
import { RAID_SIZES } from '../core/seating';

it('keeps one raid size selected and announces the remaining seats as the makeup changes', () => {
  for (const size of [0, ...RAID_SIZES]) {
    for (const tank of [0, 1, 2, 4].filter(n => n <= size)) {
      for (let healer = 0; healer <= size; healer++) {
        const html = renderToStaticMarkup(createElement(RaidSize, {
          size, makeup: { tank, healer }, onChange: () => {},
        }));
        const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
        const selected = buttons.filter(button => button.includes('aria-checked="true"'));
        expect(selected).toHaveLength(1);
        expect(selected[0]).toContain(size ? `>${size} players<` : '>any size<');
        expect(buttons.filter(button => /tabindex="0"/i.test(button))).toEqual(selected);
        if (!size) {
          expect(html).not.toContain('<select');
          expect(html).not.toContain('makeup-rest');
          continue;
        }
        expect(html).toContain(`aria-live="polite">${Math.max(0, size - tank - healer)} dps<`);
        expect([...html.matchAll(/<option[^>]* selected="">(\d+)</g)].map(m => Number(m[1]))).toEqual([tank, healer]);
      }
    }
  }
});
