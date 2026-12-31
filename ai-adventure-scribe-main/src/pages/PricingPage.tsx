/**
 * Pricing page (#227): the landing page's pricing section on its own URL, so /pricing is a real
 * page for the sitemap and for links, not the not-found page.
 */

import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';

import { FAQSection } from '@/components/launch/FAQSection';
import { PricingSection, type PricingViewer } from '@/components/launch/PricingSection';
import { launchPageContent } from '@/data/launchPageContent';

const PricingPage: React.FC<{ viewer?: PricingViewer }> = ({ viewer }) => (
  <div className="ir-table-walnut ir-app min-h-screen text-foreground">
    <Helmet>
      <title>Pricing | Infinite Realms</title>
      <meta name="description" content={launchPageContent.pricing.subtitle} />
      <meta property="og:title" content="Pricing | Infinite Realms" />
      <meta property="og:description" content={launchPageContent.pricing.subtitle} />
      <meta property="og:type" content="website" />
      <meta property="og:url" content="https://infiniterealms.app/pricing" />
      {/* #355: every Helmet page redeclares the full tag set — react-helmet-async
          deletes managed (data-rh) tags it is not told to keep. */}
      <meta property="og:image" content="https://infiniterealms.app/og-image.png" />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content="Pricing | Infinite Realms" />
      <meta name="twitter:description" content={launchPageContent.pricing.subtitle} />
      <meta name="twitter:image" content="https://infiniterealms.app/og-image.png" />
      <link rel="canonical" href="https://infiniterealms.app/pricing" />
    </Helmet>
    <header className="px-6 py-4 border-b border-white/10">
      <Link to="/" className="text-lg font-bold tracking-wide text-amber-400 hover:text-amber-300">
        ✦ INFINITE REALMS
      </Link>
    </header>
    <main id="main-content" tabIndex={-1}>
      <PricingSection viewer={viewer} />
      <div id="faq">
        <FAQSection />
      </div>
    </main>
  </div>
);

export default PricingPage;
