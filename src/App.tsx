import React from 'react';
import { Routes, Route } from 'react-router-dom';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { Home } from './pages/Home';
import { Menu } from './pages/Menu';
import { About } from './pages/About';
import { Contact } from './pages/Contact';
import { Login } from './pages/Login';
import { Cart } from './pages/Cart';
import { Account } from './pages/Account';
import { Admin } from './pages/Admin';
import { DataDeletion } from './pages/DataDeletion';
import { PrivacyPolicy } from './pages/PrivacyPolicy';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Seo } from './components/Seo';
import { CookieConsent } from './components/CookieConsent';
import { AccessibilityWidget } from './components/AccessibilityWidget';
import { Accessibility } from './pages/Accessibility';
import { VendorPage } from './pages/VendorPage';
import { VendorDashboard } from './pages/VendorDashboard';
import { AnnouncementModal } from './components/AnnouncementModal';
import { SiteStatusBanner } from './components/SiteStatusBanner';

const App: React.FC = () => (
  <div className="min-h-screen flex flex-col bg-white text-stone-800">
    <SiteStatusBanner />
    <Navbar />
    <main className="flex-1">
      <Seo />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/menu" element={<Menu />} />
        <Route path="/about" element={<About />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/login" element={<Login />} />
        <Route path="/cart" element={<Cart />} />
        <Route path="/account" element={<ProtectedRoute><Account /></ProtectedRoute>} />
        <Route path="/admin" element={<ProtectedRoute adminOnly><Admin /></ProtectedRoute>} />
        <Route path="/data-deletion" element={<DataDeletion />} />
        <Route path="/privacy-policy" element={<PrivacyPolicy />} />
        <Route path="/accessibility" element={<Accessibility />} />
        <Route path="/vendor/:slug" element={<VendorPage />} />
        <Route path="/vendor-dashboard" element={<ProtectedRoute><VendorDashboard /></ProtectedRoute>} />
      </Routes>
    </main>
    <Footer />
    <CookieConsent />
    <AccessibilityWidget />
    <AnnouncementModal />
  </div>
);

export default App;
