import type { Metadata, Viewport } from "next";
import { Inter, Montserrat, Plus_Jakarta_Sans } from "next/font/google";
import { ToastProvider } from "@/components/ui/toast";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"], display: "swap" });
// Brand lettering only (matches the Nexai logo's light, wide-set wordmark).
const montserrat = Montserrat({ variable: "--font-montserrat", subsets: ["latin"], display: "swap", weight: ["300", "400"] });
const jakarta = Plus_Jakarta_Sans({ variable: "--font-jakarta", subsets: ["latin"], display: "swap", weight: ["500", "600", "700", "800"] });

export const metadata: Metadata = {
  title: {
    default: "Nexai Revenue Recovery",
    template: "%s · Nexai Revenue Recovery",
  },
  description: "Internal revenue recovery operations platform for Nexai Digital.",
  applicationName: "Nexai Revenue Recovery",
  // iPhone "Add to Home Screen": full-screen app with the Nexai name; the
  // apple-touch-icon comes from app/apple-icon.png.
  appleWebApp: { capable: true, title: "Nexai NRR", statusBarStyle: "black" },
  formatDetection: { telephone: false, email: false, address: false },
  // Internal tool: keep it out of search engines.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#14263D",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-GB" data-scroll-behavior="smooth" className={`${inter.variable} ${jakarta.variable} ${montserrat.variable}`}>
      <body>
        <ToastProvider>{children}</ToastProvider>
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
