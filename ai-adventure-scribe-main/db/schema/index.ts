/**
 * Unified Schema Export
 *
 * Re-exports all tables, relations, and types from modular schema files.
 * This file serves as the single entry point for all schema definitions.
 */

// Export all user tables and types
export * from './users';

// Export all waitlist tables and types
export * from './waitlist';

// Export all usage and billing idempotency tables and types
export * from './usage';

// Export all blog tables and types
export * from './blog';

// Export DM reply persistence records (#1416)
export * from './dm-reply-records';

// Export all game tables and types
export * from './game';

// Export all reference tables and types
export * from './reference';

// Export all world-building tables and types
export * from './world';

// Export all combat tables and types
export * from './combat';

// Export all rest system tables and types
export * from './rest';

// Export all inventory tables and types
export * from './inventory';

// Export all progression tables and types
export * from './progression';

// Export all class features tables and types
export * from './class-features';

// Export all scenes and maps tables and types
export * from './scenes';

// Export all fog of war and vision tables and types
export * from './fog-of-war';

// Export all character permissions and folders tables and types
export * from './character-permissions';

// Export all drawings and measurements tables and types
export * from './drawings';

// Export all token tables and types
export * from './tokens';

// Export all lore keeper tables and types
export * from './lore-keeper';

// Export all spell slots tables and types
export * from './spell-slots';

// Server-authoritative tactical combat maps
export * from './tactical-maps';

// Story map: region map places and routes per starter campaign (#1752).
export * from './story-map';

// Campaign-instance journal entries (handouts in v1).
export * from './journal';

// Bi-temporal narrative fact ledger (server-authoritative narrative state).
export * from './narrative-state';

// Player feedback submitted from the Send feedback modal.
export * from './feedback';

// Persisted memory extraction job queue (#846).
export * from './memory-extraction-jobs';

// One-off data repair ledger (#253).
export * from './data-repairs';
