import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import '@brand/fonts.css';
import '@brand/tokens.css';
import './styles/kit.css';
import './styles/titlebar.css';
import './styles/app.css';

document.getElementById('boot')?.remove();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
