import Providers from '@/components/Providers';
import './globals.css';

export const metadata = {
  title: 'Silverleaf Academy — Marketing',
  description: 'Silverleaf Academy management platform',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
