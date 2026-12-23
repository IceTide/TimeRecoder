import React from 'react'
import ReactDOM from 'react-dom/client'
import { initDesktopBridge } from './platform/desktopBridge'
import { StandaloneFloatingWidget } from './components/FloatingShell'
import './styles/tokens.css'
import './styles/floating.css'

initDesktopBridge()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StandaloneFloatingWidget />
  </React.StrictMode>,
)
