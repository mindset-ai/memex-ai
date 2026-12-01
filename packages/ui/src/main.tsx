import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { UnsupportedBrowserBanner } from './components/UnsupportedBrowserBanner';
import './index.css';
import { forgetNewDesignChoice } from './forgetNewDesignChoice';

// spec-645 dec-3: there is one Spec page now; a stored new-design choice is dropped, silently.
forgetNewDesignChoice();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* spec-290 dec-3: below-floor browser notice — first in the tree so it
        paints with the app rather than after a flash of broken UI. */}
    <UnsupportedBrowserBanner />
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
