/**
 * Dice3DSection — renders the 3D dice roll for a DiceRollEmbed.
 *
 * Thin wrapper around PhysicsDiceBox (real cannon-es physics, engine-authoritative
 * results, settles naturally with no snap/pull). PhysicsDiceBox owns a single,
 * short-lived WebGL canvas and disposes it on unmount, so the previous elaborate
 * context-loss recovery code is no longer needed.
 *
 * Set VITE_DISABLE_DICE_3D=true to fall back to the (text) result display.
 */
import { AnimatePresence, motion } from 'framer-motion';
import React from 'react';

import { PhysicsDiceBox } from './physics/PhysicsDiceBox';

import type { DiceRollResult } from '@/services/dice/DiceEngine';

import { cardItem } from '@/utils/animations';

interface Dice3DSectionProps {
  result: DiceRollResult | null;
  isRolling: boolean;
  hasRolled: boolean;
  showAnimation: boolean;
  showNaturalMark?: boolean;
  soundOn: boolean;
  onSettled: () => void;
}

export const Dice3DSection: React.FC<Dice3DSectionProps> = ({
  result,
  isRolling,
  hasRolled,
  showAnimation,
  showNaturalMark,
  soundOn,
  onSettled,
}) => {
  const env = import.meta.env as Record<string, string | undefined>;
  const disabled = (env.VITE_DISABLE_DICE_3D ?? 'false').toLowerCase() === 'true';

  React.useEffect(() => {
    if (result && (!showAnimation || disabled)) onSettled();
  }, [result, showAnimation, disabled, onSettled]);

  if (!showAnimation || !hasRolled) return null;

  if (disabled) {
    return (
      <div className="h-24 mb-3 rounded-lg overflow-hidden border border-[rgba(213,176,112,0.25)] flex items-center justify-center text-xs text-gray-400 bg-black/20">
        3D dice disabled. Showing results without animation.
      </div>
    );
  }

  return (
    <AnimatePresence>
      <motion.div
        variants={cardItem}
        initial="hidden"
        animate="visible"
        exit="hidden"
        className="-mx-3 mb-3 rounded-lg overflow-hidden border border-[rgba(213,176,112,0.25)] [body.ir-table-look_&]:bg-[radial-gradient(#5e1a20,#2a0a0d)]"
      >
        <PhysicsDiceBox
          result={result}
          isRolling={isRolling}
          showAnimation={showAnimation}
          height={150}
          showNaturalMark={showNaturalMark}
          soundOn={soundOn}
          onSettled={onSettled}
        />
      </motion.div>
    </AnimatePresence>
  );
};

export default Dice3DSection;
