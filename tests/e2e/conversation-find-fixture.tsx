import {createRoot} from 'react-dom/client';
import {App} from '../../apps/web/src/App';
import '@fontsource-variable/inter';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/frontend-fidelity.css';
createRoot(document.getElementById('root')!).render(<App/>);
