import { useAuth } from "../context/AuthContext";
import AdminDashboard from "./AdminDashboard";
import AdminOpsDashboard from "./AdminOpsDashboard";

/** /admin shows the Admin operations dashboard for Admins and the full system overview for Super Admins. */
export default function AdminHome() {
  const { user } = useAuth();
  return user?.role === "admin" ? <AdminOpsDashboard /> : <AdminDashboard />;
}
