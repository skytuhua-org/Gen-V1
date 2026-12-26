import { renderFixture } from './fixture-render';
import {App} from '../../apps/web/src/App';
import '@fontsource-variable/inter';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/frontend-fidelity.css';
import './pasted-text-fixture.css';
function Fixture(){
 return <App/>;
}
renderFixture(Fixture);
