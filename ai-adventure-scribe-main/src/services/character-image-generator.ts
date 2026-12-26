/**
 * Character Image Generator Service
 *
 * Generates character portraits and design sheets using AI image generation based on D&D character data.
 * Creates detailed prompts from race, class, description, background, equipment, and personality information.
 *
 * @author AI Dungeon Master Team
 * @version 2.0 - Added dynamic theme support and detailed character sheet generation
 */

import { openRouterService, type UploadOptions } from './openrouter-service';
import { requestPicture } from './picture-request';

import type {
  CharacterPromptData,
  ImagePromptOptions,
} from '@/services/prompts/character-prompt-types';

import logger from '@/lib/logger';
import { buildCharacterImagePrompt } from '@/services/prompts/characterPrompts';

interface CharacterImageOptions {
  style?: 'portrait' | 'action' | 'full-body' | 'character-sheet' | 'expression-sheet';
  artStyle?:
    | 'fantasy-art'
    | 'anime'
    | 'realistic'
    | 'comic-book'
    | 'watercolor'
    | 'sketch'
    | 'oil-painting';
  theme?: string; // Theme override for generation
  quality?: 'low' | 'medium' | 'high'; // Image quality setting
  model?: string; // Model override (defaults to gpt-image-1-mini)
  storage?: UploadOptions; // optional storage scoping
}

/**
 * Service class for generating character images and design sheets
 */
export class CharacterImageGenerator {
  /**
   * Generate character avatar (portrait) image
   * @param characterData - Character data to base the avatar on
   * @param options - Generation options
   * @returns Promise resolving to base64 encoded image data. Rejects when no picture came.
   */
  async generateAvatarImage(
    characterData: CharacterPromptData,
    options: Omit<CharacterImageOptions, 'style'> = {},
  ): Promise<string> {
    const { artStyle = 'fantasy-art', theme = characterData.theme || 'fantasy' } = options;
    logger.info(`Generating avatar portrait with theme: ${theme}, artStyle: ${artStyle}`);
    return this.draw(this.createImagePrompt(characterData, 'portrait', artStyle, theme));
  }

  /**
   * Generate character image or design sheet
   * @param characterData - Character data to base the image on
   * @param options - Generation options including style and theme
   * @param referenceImageBase64 - Optional base64 reference image (e.g., avatar)
   * @returns Promise resolving to image URL. Rejects when no picture came.
   */
  async generateCharacterImage(
    characterData: CharacterPromptData,
    options: CharacterImageOptions = {},
    referenceImageBase64?: string,
  ): Promise<string> {
    const {
      style = 'portrait',
      artStyle = 'fantasy-art',
      theme = characterData.theme || options.theme || 'fantasy', // Use character theme, options theme, or default
    } = options;
    logger.info(`Generating ${style} with theme: ${theme}, artStyle: ${artStyle}`);
    const base64Image = await this.draw(
      this.createImagePrompt(characterData, style, artStyle, theme),
      referenceImageBase64,
    );
    return openRouterService.uploadImage(base64Image, options.storage);
  }

  /** #2373: one way to the server. The two "providers" of before were the same route. */
  private draw(prompt: string, referenceImageBase64?: string): Promise<string> {
    logger.debug('Generated prompt:', prompt);
    return requestPicture(() =>
      openRouterService.generateImage({
        prompt,
        model: 'google/gemini-2.5-flash-image',
        ...(referenceImageBase64 ? { referenceImages: [referenceImageBase64] } : {}),
      }),
    );
  }

  /**
   * Create a detailed character image prompt based on character data
   * @param characterData - Character attributes
   * @param style - Image composition style
   * @param artStyle - Art style preference
   * @param theme - Theme for design sheet (fantasy, cyberpunk, sci-fi, etc.)
   * @returns Formatted prompt string
   */
  private createImagePrompt(
    characterData: CharacterPromptData,
    style: string,
    artStyle: string,
    theme: string,
  ): string {
    return buildCharacterImagePrompt(characterData, {
      style: style as ImagePromptOptions['style'],
      artStyle: artStyle as ImagePromptOptions['artStyle'],
      theme,
    });
  }
}

// Export singleton instance
export const characterImageGenerator = new CharacterImageGenerator();
