import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/bricolage-grotesque';
import './styles/index.css';
import './styles/app.css';
import { IconProvider } from './icons';
import { MotionProvider } from './animations/motion';
import { Toast } from './components/overlays/Toast';
import { startInstallTracking } from './lib/installPrompt';
import { startThemePreference } from './lib/themePreference';
import { App } from './app/App';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root mount element');
}

startInstallTracking();
startThemePreference({ defaultChoice: 'system', themeColors: { light: '#f4f6f8', dark: '#16191d' } });

createRoot(rootEl).render(
  <StrictMode>
    <MotionProvider>
      <IconProvider>
        <Toast.Provider>
          <App />
        </Toast.Provider>
      </IconProvider>
    </MotionProvider>
  </StrictMode>,
);
