import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter, Route, Routes } from 'react-router-dom';
import { AppContextProvider } from './context/AppContext';
import { BuildPage } from './pages/BuildPage';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <HashRouter>
      <AppContextProvider>
        <Routes>
          <Route path="*" element={<BuildPage />} />
        </Routes>
      </AppContextProvider>
    </HashRouter>
  </React.StrictMode>
);
