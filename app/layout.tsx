import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PhycoLens — microalgae habitat lens",
  description:
    "A 3D globe of real microalgae occurrence records, live environmental conditions, and a transparent strain-likelihood rating for any point on Earth.",
  applicationName: "PhycoLens",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#04070c",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-abyss text-foam antialiased">{children}</body>
    </html>
  );
}
