import type { Metadata, Viewport } from "next";
import { Inter, Montserrat, Plus_Jakarta_Sans } from "next/font/google";
import { ToastProvider } from "@/components/ui/toast";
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
    <html lang="en-GB" className={`${inter.variable} ${jakarta.variable} ${montserrat.variable}`}>
      <body>
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
