import { expect, test } from 'vitest';
import { ratio } from './contrast.ts';

test('N175 N209 WCAG contrast composites placeholder opacity before linearizing sRGB', () => {
  const white = 'rgb(255, 255, 255)',
    black = 'rgb(0, 0, 0)';
  expect(ratio(black, white)).toBe(21);
  expect(ratio(white, black)).toBe(21);
  expect(ratio(white, white)).toBe(1);
  expect(ratio('rgb(98, 107, 124)', white, 0.88)).toBeCloseTo(4.156, 3);
  expect(ratio('rgba(98, 107, 124, 0.88)', white)).toBeCloseTo(4.156, 3);
  expect(ratio('rgb(98, 107, 124)', white)).toBeGreaterThan(4.5);
  expect(ratio('rgba(0, 0, 0, 0)', white)).toBe(1);
  expect(() => ratio(black, 'rgba(0, 0, 0, 0)')).toThrow();
  expect(() => ratio('unknown', white)).toThrow();
});
