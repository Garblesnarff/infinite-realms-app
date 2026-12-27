import React from 'react';

import { LegalLayout, LegalSection, SupportEmail } from './LegalLayout';

import { LEGAL_LAST_UPDATED, REFUND_DAYS } from '@/config/legal';
import { ACCOUNT_UPGRADE_PRICE } from '@/hooks/use-account-billing';

const TermsPage: React.FC = () => (
  <LegalLayout title="Terms of Service" path="/terms" lastUpdated={LEGAL_LAST_UPDATED}>
    <p>
      These terms cover your use of Infinite Realms, an AI-run tabletop role-playing game at
      infiniterealms.app. By creating an account or using the service you agree to them. Infinite
      Realms is run by an individual operator and does not yet have a company entity; "we" and "us"
      means Infinite Realms.
    </p>

    <LegalSection title="Your account">
      <p>
        Sign-in is handled by WorkOS. You must give accurate details and keep your sign-in secure.
        You must be 18 or older to use Infinite Realms. You are responsible for activity on your
        account.
      </p>
    </LegalSection>

    <LegalSection title="Legend subscription">
      <p>
        The Legend plan costs {ACCOUNT_UPGRADE_PRICE.amount} per month, billed monthly in advance
        through Stripe. It renews automatically until you cancel. You can cancel any time from your
        account; you keep access until the end of the period you already paid for.
      </p>
      <p>
        If you cancel within {REFUND_DAYS} days of your first charge, email us and we refund that
        charge in full. After that there are no refunds; you can cancel any time and keep access
        until the end of the period you already paid for. We may change prices or plan features with
        notice before your next billing date.
      </p>
    </LegalSection>

    <LegalSection title="AI-generated content">
      <p>
        The Dungeon Master, characters, narration, images and voices in Infinite Realms are made by
        AI models. Output can be wrong, odd, or upsetting, and it is not professional advice. We do
        not promise it is accurate, unique or free of material that resembles existing works. You
        are responsible for how you use it outside the service.
      </p>
    </LegalSection>

    <LegalSection title="Your content">
      <p>
        You keep ownership of the text you write, such as characters and campaign ideas. You give us
        a licence to store, process and display it, and to send it to our AI providers, only so we
        can run the service for you. Do not submit anything unlawful, or anything you have no right
        to share.
      </p>
    </LegalSection>

    <LegalSection title="Acceptable use">
      <p>
        Do not attack, overload or probe the service, resell access, scrape it in bulk, share your
        account, or use it to harass others or to make unlawful content. We may suspend or end
        accounts that break these terms.
      </p>
    </LegalSection>

    <LegalSection title="Game rules and third-party material">
      <p>
        Infinite Realms is not affiliated with or endorsed by Wizards of the Coast. D&D content uses
        SRD/OGL licensed material where applicable. Other names belong to their owners.
      </p>
      <p>
        This work includes material adapted from the System Reference Document 5.1 (&quot;SRD
        5.1&quot;) by Wizards of the Coast LLC and available at
        https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under
        the Creative Commons Attribution 4.0 International License available at
        https://creativecommons.org/licenses/by/4.0/legalcode.
      </p>
    </LegalSection>

    <LegalSection title="Availability and liability">
      <p>
        The service is in beta and is provided "as is". It may change, be interrupted or lose data.
        To the extent the law allows, we are not liable for indirect or consequential loss, and our
        total liability for any claim is limited to what you paid us in the 12 months before it.
        Nothing here limits rights that the law does not allow us to limit. These terms are governed
        by the laws of the State of Wisconsin, USA.
      </p>
    </LegalSection>

    <LegalSection title="Changes and contact">
      <p>
        We may update these terms; continuing to use the service after a change means you accept it.
        Questions: <SupportEmail />.
      </p>
    </LegalSection>
  </LegalLayout>
);

export default TermsPage;
