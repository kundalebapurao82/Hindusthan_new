import { useEffect, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { RequireAuth, RequirePermission, RequireRole } from './components/RouteGuards';
import { APP_FALLBACK_TITLE, APP_NAME } from './lib/brand';
import { homePathFor } from './lib/constants';
import type { Permission } from './lib/permissions';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { LoginPage } from './pages/LoginPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { UnauthorizedPage } from './pages/UnauthorizedPage';
import { AdminAccountsPage } from './pages/admin/AdminAccountsPage';
import { AdminAuditLogsPage } from './pages/admin/AdminAuditLogsPage';
import { AdminInventoryPage } from './pages/admin/AdminInventoryPage';
import { AdminLayout } from './pages/admin/AdminLayout';
import { AdminSettingsPage } from './pages/admin/AdminSettingsPage';
import { AdminStockUpdatePage } from './pages/admin/AdminStockUpdatePage';
import { PlatformTenantsPage } from './pages/platform/PlatformTenantsPage';
import { GraphReportsPage } from './pages/reports/GraphReportsPage';
import { SalesReportsPage } from './pages/reports/SalesReportsPage';
import { AccountingReportsPage } from './pages/shared/AccountingReportsPage';
import { AccountingReportDetailPage } from './pages/shared/AccountingReportDetailPage';
import { CreateOrderPage } from './pages/shared/CreateOrderPage';
import { CreditNotesPage } from './pages/shared/CreditNotesPage';
import { DebitNotesPage } from './pages/shared/DebitNotesPage';
import { ExpensesPage } from './pages/shared/ExpensesPage';
import { PurchasesPage } from './pages/shared/PurchasesPage';
import { PurchasePaymentsPage } from './pages/shared/PurchasePaymentsPage';
import { PartyPaymentsPage } from './pages/shared/PartyPaymentsPage';
import { SalesTransactionsPage } from './pages/shared/SalesTransactionsPage';
import { StaffHomePage } from './pages/shared/StaffHomePage';
import { SuppliersPage } from './pages/shared/SuppliersPage';
import { FulfillmentQueuePage } from './pages/worker/FulfillmentQueuePage';
import { WorkerInventoryPage } from './pages/worker/WorkerInventoryPage';
import { WorkerLayout } from './pages/worker/WorkerLayout';
import { useAuthStore } from './stores/authStore';

const guard = (anyOf: Permission[], element: JSX.Element) => (
  <RequirePermission anyOf={anyOf}>{element}</RequirePermission>
);

function AppRoutes() {
  const fetchMe = useAuthStore((s) => s.fetchMe);
  const { user, initialized } = useAuthStore();
  const location = useLocation();
  const [bootRedirectChecked, setBootRedirectChecked] = useState(false);

  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);

  useEffect(() => {
    if (!initialized || bootRedirectChecked) return;
    setBootRedirectChecked(true);
  }, [initialized, bootRedirectChecked]);

  useEffect(() => {
    const firmTitle = user?.shop_settings?.firm_name || user?.tenant?.shop_name;
    document.title = firmTitle || APP_NAME || APP_FALLBACK_TITLE;
  }, [user]);

  // On page reload / hard reload while logged in, return directly to the user's Home page.
  if (
    initialized &&
    !bootRedirectChecked &&
    user &&
    user.profile_completed
  ) {
    const homePath = homePathFor(user.role);
    if (location.pathname !== homePath || location.search !== '') {
      return <Navigate to={homePath} replace />;
    }
  }

  return (
    <Routes>
      <Route path="/" element={<LoginPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/onboarding" element={<OnboardingPage />} />
      <Route path="/unauthorized" element={<UnauthorizedPage />} />

      <Route
        path="/platform"
        element={
          <RequireAuth>
            <RequireRole allowedRoles={['SUPER_ADMIN']}>
              <PlatformTenantsPage />
            </RequireRole>
          </RequireAuth>
        }
      />

      <Route
        path="/admin"
        element={
          <RequireAuth>
            <RequireRole allowedRoles={['ADMIN']}>
              <AdminLayout />
            </RequireRole>
          </RequireAuth>
        }
      >
        <Route index element={<StaffHomePage />} />
        <Route path="create-order" element={guard(['orders.process'], <CreateOrderPage />)} />
        <Route path="inventory" element={guard(['products.manage'], <AdminInventoryPage />)} />
        <Route path="stock" element={guard(['inventory.manage'], <AdminStockUpdatePage />)} />
        <Route path="orders" element={guard(['orders.process', 'billing.create'], <FulfillmentQueuePage />)} />
        <Route path="sales" element={guard(['invoices.view'], <SalesTransactionsPage />)} />
        <Route path="payments" element={guard(['payments.view'], <PartyPaymentsPage />)} />
        <Route path="credit-notes" element={guard(['credit_notes.view'], <CreditNotesPage />)} />
        <Route path="purchases" element={guard(['purchases.view', 'purchases.manage'], <PurchasesPage />)} />
        <Route path="purchase-payments" element={guard(['purchases.view', 'purchases.manage'], <PurchasePaymentsPage />)} />
        <Route path="suppliers" element={guard(['suppliers.manage', 'purchases.view', 'purchases.manage'], <SuppliersPage />)} />
        <Route path="debit-notes" element={guard(['debit_notes.manage', 'purchases.view', 'purchases.manage'], <DebitNotesPage />)} />
        <Route path="expenses" element={guard(['expenses.manage', 'purchases.view'], <ExpensesPage />)} />
        <Route path="reports/sales" element={guard(['reports.sales'], <SalesReportsPage />)} />
        <Route path="reports/graphs" element={guard(['reports.graphs'], <GraphReportsPage />)} />
        <Route path="accounting" element={guard(['accounting.export'], <AccountingReportsPage />)} />
        <Route path="accounting/report/:reportKey" element={guard(['accounting.export'], <AccountingReportDetailPage />)} />
        <Route
          path="settings"
          element={guard(['settings.business', 'settings.gst', 'backups.manage'], <AdminSettingsPage />)}
        />
        <Route
          path="accounts"
          element={guard(['parties.manage', 'workers.manage', 'admins.manage'], <AdminAccountsPage />)}
        />
        <Route path="audit-logs" element={guard(['audit.view'], <AdminAuditLogsPage />)} />
      </Route>

      <Route
        path="/worker"
        element={
          <RequireAuth>
            <RequireRole allowedRoles={['WORKER', 'ADMIN']}>
              <WorkerLayout />
            </RequireRole>
          </RequireAuth>
        }
      >
        <Route index element={<StaffHomePage />} />
        <Route path="create-order" element={guard(['orders.process'], <CreateOrderPage />)} />
        <Route path="orders" element={guard(['orders.process', 'billing.create'], <FulfillmentQueuePage />)} />
        <Route path="sales" element={guard(['invoices.view'], <SalesTransactionsPage />)} />
        <Route path="payments" element={guard(['payments.view'], <PartyPaymentsPage />)} />
        <Route path="credit-notes" element={guard(['credit_notes.view'], <CreditNotesPage />)} />
        <Route path="purchases" element={guard(['purchases.view', 'purchases.manage'], <PurchasesPage />)} />
        <Route path="purchase-payments" element={guard(['purchases.view', 'purchases.manage'], <PurchasePaymentsPage />)} />
        <Route path="suppliers" element={guard(['suppliers.manage', 'purchases.view', 'purchases.manage'], <SuppliersPage />)} />
        <Route path="debit-notes" element={guard(['debit_notes.manage', 'purchases.view', 'purchases.manage'], <DebitNotesPage />)} />
        <Route path="expenses" element={guard(['expenses.manage', 'purchases.view'], <ExpensesPage />)} />
        <Route path="reports/sales" element={guard(['reports.sales'], <SalesReportsPage />)} />
        <Route path="reports/graphs" element={guard(['reports.graphs'], <GraphReportsPage />)} />
        <Route path="accounting" element={guard(['accounting.export'], <AccountingReportsPage />)} />
        <Route path="accounting/report/:reportKey" element={guard(['accounting.export'], <AccountingReportDetailPage />)} />
        <Route path="inventory" element={guard(['inventory.view'], <WorkerInventoryPage />)} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
