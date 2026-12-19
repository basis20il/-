import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

// אזהרת אבטחה: הבדיקה כאן היא נוחות תצוגה בלבד — היא לא הגנה.
// כל מי שפותח DevTools יכול לעקוף אותה. ההגנה האמיתית היא בצד שרת:
// מדיניות RLS ב-Supabase (ראו supabase/migrations/202612200001_*)
// ופונקציית admin-action שבודקת is_admin ב-DB לפני כל פעולת ניהול.
export const ProtectedRoute: React.FC<{ children: React.ReactElement; adminOnly?: boolean }> = ({ children, adminOnly }) => {
  const { session, profile, loading } = useAuth();

  if (loading) {
    return <div className="flex items-center justify-center py-32 text-amber-800">טוען...</div>;
  }
  if (!session) return <Navigate to="/login" replace />;
  if (adminOnly && !profile?.is_admin) return <Navigate to="/" replace />;
  return children;
};
