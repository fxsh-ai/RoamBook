import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/bricolage-grotesque';
import './styles/index.css';
import './styles/app.css';
import { IconProvider } from './icons';
import { MotionProvider } from './animations/motion';
import { Toast } from './components/overlays/Toast';
import { startThemePreference } from './lib/themePreference';
import { App } from './app/App';
import { WorkbenchApp } from './workbench/WorkbenchApp';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root mount element');
}

startThemePreference({ defaultChoice: 'system', themeColors: { light: '#f4f6f8', dark: '#16191d' } });

/** The ingestion workbench stays reachable at /workbench while the importer moves into the app. */
const screen: ReactNode = window.location.pathname.startsWith('/workbench') ? <WorkbenchApp /> : <App />;

createRoot(rootEl).render(
  <StrictMode>
    <MotionProvider>
      <IconProvider>
        <Toast.Provider>{screen}</Toast.Provider>
      </IconProvider>
    </MotionProvider>
  </StrictMode>,
);
