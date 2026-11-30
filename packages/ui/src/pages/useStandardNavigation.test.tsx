// The Standards agent's render_navigate (surface 'standard') must move the page. Before
// this hook no Standards page listened, so the agent said "I've navigated you to std-13"
// and the page stayed on the list.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import type { ScaffoldNav } from '../components/ChatContext';

const chat = vi.hoisted(() => ({ value: { scaffoldNav: null as ScaffoldNav | null } }));
vi.mock('../components/ChatContext', () => ({
  useOptionalChat: () => chat.value,
}));
vi.mock('../utils/tenantUrl', () => ({ tenantPath: (p: string) => `/ns/mx${p}` }));

import { useStandardNavigation, parseStandardRef } from './useStandardNavigation';

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{loc.pathname + loc.hash}</p>;
}
function ListPage() {
  useStandardNavigation(undefined, false);
  return <Where />;
}
function StandardPage({ handle }: { handle: string }) {
  useStandardNavigation(handle, true);
  return (
    <>
      <Where />
      <ul>
        <li data-testid="clause-row-cl-29">clause 29</li>
      </ul>
    </>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/ns/mx/standards" element={<ListPage />} />
        <Route path="/ns/mx/standards/std-13" element={<StandardPage handle="std-13" />} />
        <Route path="/ns/mx/standards/std-7" element={<StandardPage handle="std-7" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  chat.value = { scaffoldNav: null };
  Element.prototype.scrollIntoView = vi.fn();
});

describe('parseStandardRef', () => {
  it('reads the Standard and clause from a short or canonical ref', () => {
    expect(parseStandardRef('std-13')).toEqual({ std: 'std-13', clause: undefined });
    expect(parseStandardRef('ns/mx/standards/std-13/clauses/cl-29')).toEqual({ std: 'std-13', clause: 29 });
    expect(parseStandardRef('cl-4')).toEqual({ std: undefined, clause: 4 });
  });
});

describe('useStandardNavigation', () => {
  it('from the list, the agent naming a Standard opens it', () => {
    const view = renderAt('/ns/mx/standards');
    chat.value = { scaffoldNav: { seq: 1, target: { surface: 'standard', ref: 'std-13' } } };
    view.rerender(
      <MemoryRouter initialEntries={['/ns/mx/standards']}>
        <Routes>
          <Route path="/ns/mx/standards" element={<ListPage />} />
          <Route path="/ns/mx/standards/std-13" element={<StandardPage handle="std-13" />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('where').textContent).toBe('/ns/mx/standards/std-13');
  });

  it('on a Standard, a clause ref scrolls to and highlights that clause', () => {
    const view = renderAt('/ns/mx/standards/std-13');
    chat.value = { scaffoldNav: { seq: 2, target: { surface: 'standard', ref: 'cl-29' } } };
    view.rerender(
      <MemoryRouter initialEntries={['/ns/mx/standards/std-13']}>
        <Routes>
          <Route path="/ns/mx/standards/std-13" element={<StandardPage handle="std-13" />} />
        </Routes>
      </MemoryRouter>,
    );
    const row = screen.getByTestId('clause-row-cl-29');
    expect(row.scrollIntoView).toHaveBeenCalled();
    expect(row.className).toContain('ring-2');
  });

  it('ignores navigation meant for another surface', () => {
    const view = renderAt('/ns/mx/standards');
    chat.value = { scaffoldNav: { seq: 3, target: { surface: 'spec', ref: 'dec-1' } } };
    view.rerender(
      <MemoryRouter initialEntries={['/ns/mx/standards']}>
        <Routes>
          <Route path="/ns/mx/standards" element={<ListPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('where').textContent).toBe('/ns/mx/standards');
  });
});
