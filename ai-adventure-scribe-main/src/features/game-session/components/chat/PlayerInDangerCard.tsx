import React, { useRef } from 'react';

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

interface PlayerInDangerCardProps {
  open: boolean;
  /** He wrote about his hero: the message goes the normal way. */
  onMeantHero: () => void;
  /** Also Esc. Nothing is sent and the words stay in the box. */
  onGoBack: () => void;
  /** The card is gone: the focus goes back to the message box. */
  onClosed: () => void;
}

const HelpLink = ({ href, children }: { href: string; children: string }): React.ReactElement => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="py-1 font-semibold underline underline-offset-4"
  >
    {children}
  </a>
);

/**
 * Opens in place of sending when a message is probably about the player's own life (#66).
 * Keep the words this plain. They do not ask what he plans, and they promise nothing.
 */
export function PlayerInDangerCard({
  open,
  onMeantHero,
  onGoBack,
  onClosed,
}: PlayerInDangerCardProps): React.ReactElement {
  const textRef = useRef<HTMLDivElement>(null);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onGoBack()}>
      <AlertDialogContent
        className="max-h-[100dvh] w-[calc(100%-1.5rem)] gap-3 overflow-y-auto rounded-lg p-4 text-foreground sm:p-6"
        // The text has the focus, so a held Enter key presses nothing.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          textRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <AlertDialogTitle>Are you okay?</AlertDialogTitle>
        <AlertDialogDescription
          asChild
          className="space-y-3 text-base leading-relaxed text-foreground"
        >
          {/* It is read, not pressed: no gold frame (the game's :focus-visible) around it. */}
          <div ref={textRef} tabIndex={-1} style={{ outline: 'none' }}>
            <p>
              This is a game told by an AI, and it cannot help in an emergency. If you are thinking
              about hurting yourself, please talk to a person now.
            </p>
            <p>
              In the US, <HelpLink href="tel:988">call</HelpLink> or{' '}
              <HelpLink href="sms:988">text 988</HelpLink>, or chat at{' '}
              <HelpLink href="https://988lifeline.org">988lifeline.org</HelpLink>. It is free, day
              and night.
            </p>
            <p>
              Anywhere else, call your local emergency number, or find a line for your country at{' '}
              <HelpLink href="https://findahelpline.com">findahelpline.com</HelpLink>.
            </p>
          </div>
        </AlertDialogDescription>
        <div className="grid grid-cols-2 gap-3">
          <Button type="button" variant="outline" className="h-12 px-2" onClick={onMeantHero}>
            I meant my hero
          </Button>
          <Button type="button" variant="outline" className="h-12 px-2" onClick={onGoBack}>
            Go back
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
