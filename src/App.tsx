import { Suspense, lazy } from "react";
import { Routes, Route, Navigate } from "react-router";
import UserApp from "@/pages/UserApp";
import Home from "@/pages/Home";

const Admin = lazy(() => import("@/pages/Admin"));

export default function App() {
  return (
    <Suspense fallback={<div className="flex min-h-100dvh items-center justify-center bg-black text-sm text-white">Loading…</div>}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/desk" element={<UserApp />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
