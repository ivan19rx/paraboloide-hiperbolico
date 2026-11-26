import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Paraboloide Hiperbólico Interativo",
  description: "Visualize e explore superfícies z = f(x, y) em 3D",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
