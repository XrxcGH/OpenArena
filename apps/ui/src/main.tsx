import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { initUiScale } from './lib/uiScale.js';
import { Fault, WindowFault } from './shell/Fault.js';
import '@brand/fonts.css';
import '@brand/tokens.css';
import './styles/kit.css';
import './styles/titlebar.css';
import './styles/app.css';

initUiScale();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Fault fallback={() => <WindowFault />}>
      <App />
    </Fault>
  </StrictMode>,
);

// The startup screen fades out once the shell is up; under reduced motion it goes at once.
const boot = document.getElementById('boot');
if (boot) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduce) boot.remove();
  else {
    requestAnimationFrame(() => boot.classList.add('gone'));
    boot.addEventListener('transitionend', () => boot.remove(), { once: true });
    setTimeout(() => boot.remove(), 600);
  }
}
