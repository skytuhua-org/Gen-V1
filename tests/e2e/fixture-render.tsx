import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';

/** Shared mount for single-fixture browser entries: render once into #root. */
export function renderFixture(Fixture: ComponentType) {
  createRoot(document.getElementById('root')!).render(<Fixture />);
}
