import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { AuthProvider } from '../src/contexts/AuthContext';
import CampaignDetailPage from '../src/pages/CampaignDetailPage';
import '../src/index.css';

// #1974 harness: the real campaign page at /explore/abyssal-descent. The spec answers the
// page's own Supabase requests with the stored Abyssal Descent row.
function App(): React.JSX.Element {
  return (
    <HelmetProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={['/explore/abyssal-descent']}>
          <Routes>
            <Route path="/explore/:slug" element={<CampaignDetailPage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </HelmetProvider>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
