import type { Metadata, Viewport } from "next";
import { Archivo, Inter } from "next/font/google";
import "./globals.css";
import SiteAnalytics from "@/components/SiteAnalytics";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin"], axes: ["wdth"] });

const DESCRIPTION = "Type your NYC address. Know if your landlord is breaking the heat law right now, with your building's record and a ready-to-send complaint.";
const SHARE_TITLE = "Is your landlord breaking the heat law right now?";

// Absolute base for share URLs (og:url, og:image). NEXT_PUBLIC_SITE_URL wins; on Vercel the project's production
// domain (VERCEL_PROJECT_PRODUCTION_URL, set at build and run time, without the scheme) is used; else localhost,
// so on other hosts NEXT_PUBLIC_SITE_URL must be set before building.
function siteUrl(): URL {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return new URL(explicit);
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return new URL(`https://${vercel.replace(/^https?:\/\//, "")}`);
  return new URL("http://localhost:3000");
}

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  // Other sites, and this site's own pages (document.referrer, read by the page-view statistics), see only this site's
  // origin, never a page address that could hold a typed address.
  referrer: "strict-origin",
  title: "No Heat NYC: are you owed heat right now?",
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "No Heat NYC", title: SHARE_TITLE, description: DESCRIPTION, url: "/" },
  twitter: { card: "summary_large_image", title: SHARE_TITLE, description: DESCRIPTION },
};

export const viewport: Viewport = {
  themeColor: "#0b1320", // --bg in app/globals.css
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${archivo.variable} h-full antialiased`}>
      <body className="h-full">
        {children}
        <SiteAnalytics />
      </body>
    </html>
  );
}
