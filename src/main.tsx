import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { installDevBrowserShim } from './web/dev-browser-shim';
if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) installDevBrowserShim();
createRoot(document.getElementById('root')!).render(<App />);
