import React from 'react'
import ReactDOM from 'react-dom/client'
import { initDesktopBridge } from './platform/desktopBridge'
import App from './App'
import './styles/tokens.css'
import './styles/base.css'
import './styles/layout.css'
import './styles/floating.css'
import './styles/components.css'
import './styles/pages.css'

initDesktopBridge()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
