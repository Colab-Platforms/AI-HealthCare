import AdminLayout, { SUPER_ADMIN_NAV_GROUPS } from "./AdminLayout";

export default function SuperAdminLayout({ children }) {
  return (
    <AdminLayout navGroups={SUPER_ADMIN_NAV_GROUPS} homePath="/super-admin">
      {children}
    </AdminLayout>
  );
}
