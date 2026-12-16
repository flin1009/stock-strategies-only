"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export default function LogoutButton() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    api.getSession().then((s) => {
      if (s.cloudflare && s.authenticated) setVisible(true);
    });
  }, []);

  if (!visible) return null;

  async function onLogout() {
    try {
      await api.logout();
    } finally {
      window.location.href = "/";
    }
  }

  return (
    <button
      onClick={onLogout}
      className="ml-auto px-3 py-1.5 rounded-md text-xs text-muted hover:text-text hover:bg-panel border border-line"
    >
      登出
    </button>
  );
}
