/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { 
  Globe, 
  Download, 
  ArrowRight, 
  ShieldCheck, 
  MapPin, 
  Zap, 
  Smartphone, 
  Sparkles, 
  X, 
  UserCheck, 
  Navigation, 
  TrendingUp, 
  Lock, 
  Layers, 
  CheckCircle2,
  Cpu,
  MessageSquare
} from 'lucide-react';

export default function App() {
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMessage, setModalMessage] = useState('');
  const [activeTab, setActiveTab] = useState<'passenger' | 'driver' | 'ind' | 'assistive' | 'security'>('passenger');
  const webUrl = 'https://the-masterminds.vercel.app';
  const apkDownloadUrl = '/assets/aistudio/app-debug.apk';

  const handleDownloadAndroid = async (e: React.MouseEvent) => {
    e.preventDefault();
    try {
      const response = await fetch(apkDownloadUrl);
      if (!response.ok) {
        throw new Error('Failed to fetch APK');
      }
      const blob = await response.blob();
      const apkBlob = new Blob([blob], { type: 'application/vnd.android.package-archive' });
      const url = window.URL.createObjectURL(apkBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Goride.apk';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    } catch {
      window.location.href = apkDownloadUrl;
    }
  };

  return (
    <div className="min-h-screen text-white flex flex-col font-sans selection:bg-[#f04e23] selection:text-white relative overflow-x-hidden bg-[#071321]">
      {/* Fixed Full-Page Map Background from WhatsApp image */}
      <div className="fixed inset-0 z-0 pointer-events-none w-screen h-screen">
        <img
          src="/assets/aistudio/WhatsApp_Image_2026-12-20_at_1.09.18_AM_c2d08a9d.jpeg"
          alt="GoRide Map Background"
          className="w-full h-full object-cover object-center opacity-85 filter contrast-110 scale-105"
        />
        {/* Soft dark overlay for perfect text contrast on light map background */}
        <div className="absolute inset-0 bg-[#071321]/65 backdrop-blur-[0.5px]"></div>
        <div className="absolute inset-0 bg-gradient-to-b from-[#071321]/70 via-[#071321]/55 to-[#071321]/85"></div>
      </div>

      {/* Top Header */}
      <header className="w-full px-6 md:px-16 py-5 flex items-center justify-between border-b border-white/20 bg-[#071321]/75 backdrop-blur-md sticky top-0 z-50 shadow-xl">
        <div className="cursor-pointer flex items-center" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
          <img 
            src="/assets/aistudio/logo_pic_774d4d96.png" 
            alt="GoRide Logo" 
            className="h-9 md:h-11 w-auto object-contain"
          />
        </div>
        <nav className="hidden md:flex items-center gap-8 text-sm text-slate-200 font-semibold drop-shadow">
          <a href="#features" className="hover:text-[#f04e23] transition-colors">Features</a>
          <a href="#ind" className="hover:text-[#f04e23] transition-colors">IND Dispatch</a>
          <a href="#assistive" className="hover:text-[#f04e23] transition-colors">Intelligence</a>
          <a href="#security" className="hover:text-[#f04e23] transition-colors">Security</a>
        </nav>
        <div className="flex items-center gap-3">
          <a
            href={webUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden sm:inline-flex items-center gap-2 bg-[#f04e23] hover:bg-[#d83f19] text-white text-xs md:text-sm font-semibold px-4 py-2 rounded-full transition-all shadow-lg shadow-[#f04e23]/30 active:scale-95 cursor-pointer"
          >
            <Globe className="w-4 h-4" />
            <span>Continue with Web</span>
          </a>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col items-center relative z-10">
        {/* Hero Section */}
        <section className="w-full relative px-4 py-24 md:py-36 flex flex-col items-center justify-center border-b border-white/15">
          <div className="max-w-5xl mx-auto text-center flex flex-col items-center">
            {/* Badge */}
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/25 text-xs font-bold text-slate-100 mb-6 shadow-2xl tracking-wide uppercase">
              <Sparkles className="w-3.5 h-3.5 text-[#f04e23]" />
              <span>Project Features & Innovation Profile</span>
            </div>

            {/* Main Headline */}
            <h1 className="text-4xl sm:text-6xl md:text-7xl font-black tracking-tight text-white max-w-4xl leading-[1.08] mb-6 drop-shadow-[0_4px_12px_rgba(0,0,0,0.9)]">
              Rides across Biratnagar, the moment you need them.
            </h1>

            {/* Subtitle */}
            <p className="text-base sm:text-lg md:text-xl text-slate-100 max-w-2xl mb-12 font-medium leading-relaxed drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
              A locally grounded ride platform featuring multi-signal Instant Neighbour Dispatch (IND), landmark-aware pickup selection, and practical driver operational tools.
            </p>

            {/* Exactly two dummy buttons as requested */}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4 w-full max-w-md sm:max-w-none">
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 bg-[#f04e23] hover:bg-[#df441c] text-white font-bold text-base px-8 py-4 rounded-xl transition-all shadow-2xl shadow-[#f04e23]/50 hover:shadow-[#f04e23]/70 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
              >
                <Globe className="w-5 h-5" />
                <span>Continue with Web</span>
                <ArrowRight className="w-4 h-4 ml-1" />
              </a>

              <button
                onClick={handleDownloadAndroid}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 bg-[#0b1a2f]/85 hover:bg-[#142948] text-white font-bold text-base px-8 py-4 rounded-xl border border-white/30 backdrop-blur-md transition-all shadow-2xl hover:border-white/50 hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
              >
                <Download className="w-5 h-5 text-slate-200" />
                <span>Download for Android</span>
              </button>
            </div>
          </div>
        </section>

        {/* Thorough Feature Profile Section */}
        <section id="features" className="w-full max-w-7xl mx-auto px-6 py-24">
          <div className="text-center max-w-3xl mx-auto mb-16">
            <h2 className="text-xs font-bold uppercase tracking-widest text-[#f04e23] mb-3 drop-shadow">Comprehensive Platform Breakdown</h2>
            <h3 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight mb-4 drop-shadow-lg">
              Designed for Passengers, Drivers & Administrators
            </h3>
            <p className="text-slate-100 text-base font-medium drop-shadow">
              Explore the detailed architectural capabilities and innovative modules powering GoRide.
            </p>
          </div>

          {/* Interactive Feature Tabs */}
          <div className="flex flex-wrap justify-center gap-2 mb-12">
            <a
              href="#features"
              onClick={(e) => { e.preventDefault(); }}
              className="px-5 py-3 rounded-xl text-sm font-semibold transition-all cursor-pointer flex items-center gap-2 shadow-lg bg-[#f04e23] text-white shadow-[#f04e23]/40"
            >
              <Navigation className="w-4 h-4" />
              <span>Platform Core Overview</span>
            </a>
          </div>

          {/* Feature Showcase Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <MapPin className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Pickup & Destination Selection</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Type place names, use suggestions, or pin stops on a map. GPS coordinates are stored separately from human-readable labels to ensure accurate local meeting points.
              </p>
            </div>
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <Zap className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Instant Neighbour Dispatch (IND)</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Combines eligibility checks with estimated arrival times, offer-response history, confidence-adjusted ratings, and reliability scoring.
              </p>
            </div>
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <UserCheck className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Driver Operations & Coach</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Application approval workflows, online/offline GPS availability, earnings coach summaries, and vehicle-specific subscription options.
              </p>
            </div>
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <Cpu className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Assistive Intelligence</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Deterministic booking assistants, place name suggestions, demand forecasting, safety monitors, and fraud signal detectors.
              </p>
            </div>
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Security & RBAC</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Server-enforced role-based access for passengers, drivers, and admins with PostgreSQL integrity, migrations, and audit logging.
              </p>
            </div>
            <div className="space-y-3 p-6 rounded-2xl bg-black/60 border border-white/10 hover:border-white/25 transition-all shadow-lg backdrop-blur-md">
              <div className="w-10 h-10 rounded-xl bg-[#f04e23]/30 flex items-center justify-center text-[#f04e23] mb-4">
                <TrendingUp className="w-5 h-5" />
              </div>
              <h4 className="text-lg font-bold text-white">Fare & Route Preview</h4>
              <p className="text-slate-200 text-sm leading-relaxed">
                Estimates fare from chosen stops and vehicle class with distance basis and road previews before booking, reducing fare uncertainty.
              </p>
            </div>
          </div>
        </section>

        {/* Bottom CTA Banner */}
        <section className="w-full bg-[#071321]/80 border-t border-b border-white/20 py-16 px-6 text-center backdrop-blur-xl">
          <div className="max-w-3xl mx-auto space-y-6">
            <h2 className="text-3xl font-extrabold text-white drop-shadow-lg">Ready to experience GoRide?</h2>
            <p className="text-slate-200 text-sm sm:text-base font-medium drop-shadow">
              Explore the web platform or download the Android application preview.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4 pt-4">
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 bg-[#f04e23] hover:bg-[#df441c] text-white font-bold text-base px-8 py-4 rounded-xl transition-all shadow-2xl shadow-[#f04e23]/40 cursor-pointer"
              >
                <Globe className="w-5 h-5" />
                <span>Continue with Web</span>
              </a>
              <button
                onClick={handleDownloadAndroid}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 bg-[#0b1a2f]/90 hover:bg-[#142948] text-white font-bold text-base px-8 py-4 rounded-xl border border-white/30 transition-all shadow-2xl cursor-pointer"
              >
                <Download className="w-5 h-5 text-slate-200" />
                <span>Download for Android</span>
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="w-full px-6 md:px-16 py-8 border-t border-white/20 bg-[#071321]/90 backdrop-blur-xl relative z-10 flex flex-col md:flex-row items-center justify-between gap-4 text-xs md:text-sm text-slate-300">
        <div>
          <img 
            src="/assets/aistudio/logo_pic_774d4d96.png" 
            alt="GoRide Logo" 
            className="h-8 w-auto object-contain"
          />
        </div>
        <div className="flex items-center gap-6 font-medium">
          <a href={webUrl} target="_blank" rel="noopener noreferrer" className="hover:text-white transition-colors">
            Continue with Web
          </a>
          <button onClick={handleDownloadAndroid} className="hover:text-white transition-colors cursor-pointer bg-transparent border-none text-slate-300">
            Download for Android
          </button>
        </div>
        <div className="text-slate-400">
          © 2026 GoRiDE. All rights reserved.
        </div>
      </footer>

      {/* Interactive Dummy Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-fade-in">
          <div className="bg-[#0b1a2f] border border-white/20 rounded-2xl max-w-md w-full p-6 shadow-2xl relative">
            <button
              onClick={() => setModalOpen(false)}
              className="absolute top-4 right-4 text-slate-300 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-[#f04e23]/20 flex items-center justify-center text-[#f04e23]">
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-white">GoRide Landing Preview</h3>
                <p className="text-xs text-slate-300">Restricted Preview Mode</p>
              </div>
            </div>
            <p className="text-slate-200 text-sm mb-6 leading-relaxed">
              {modalMessage}
            </p>
            <div className="flex justify-end">
              <button
                onClick={() => setModalOpen(false)}
                className="bg-[#f04e23] hover:bg-[#d83f19] text-white text-sm font-semibold px-5 py-2.5 rounded-xl transition-all shadow-md"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
