import { Routes, Route, Navigate } from "react-router";
import UserApp from "@/pages/UserApp";
import Admin from "@/pages/Admin";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<UserApp />} />
      <Route path="/admin" element={<Admin />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
