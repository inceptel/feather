import { render } from 'solid-js/web'
import 'katex/dist/katex.min.css'
import './styles/app.css'
import './styles/media.css'
import './styles/inbox.css'
import './styles/bug.css'
import { installBugErrorCapture } from './lib/bugCapture'
import App from './App'

installBugErrorCapture()
render(() => <App />, document.getElementById('root')!)
