/*
 *  Sol Calls — Decentralized Prediction Protocol on Solana
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import { ToastProvider } from './contexts/ToastContext'
import { SessionWalletProvider } from './contexts/SessionWalletContext'
import { DataPrefetchProvider } from './contexts/DataPrefetchContext'
import { ProfileProvider } from './contexts/ProfileContext'
import { SoundProvider } from './contexts/SoundContext'
import App from './App'
import './index.css'

const queryClient = new QueryClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <SessionWalletProvider>
            <DataPrefetchProvider>
              <ProfileProvider>
                <SoundProvider>
                  <App />
                </SoundProvider>
              </ProfileProvider>
            </DataPrefetchProvider>
          </SessionWalletProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
