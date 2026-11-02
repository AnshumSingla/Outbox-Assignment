import { Navigate, Route, Routes } from 'react-router-dom';
import { ComposePage } from './features/compose/ComposePage';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';
import { EmailDetailPage } from './features/emails/EmailDetailPage';
import { EmailListPage } from './features/emails/EmailListPage';
import { AppLayout } from './features/layout/AppLayout';

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route path="/scheduled" element={<EmailListPage key="scheduled" tab="scheduled" />} />
          <Route path="/sent" element={<EmailListPage key="sent" tab="sent" />} />
        </Route>
        <Route path="/emails/:id" element={<EmailDetailPage />} />
        <Route path="/compose" element={<ComposePage />} />
      </Route>
      <Route path="*" element={<Navigate to="/scheduled" replace />} />
    </Routes>
  );
}
