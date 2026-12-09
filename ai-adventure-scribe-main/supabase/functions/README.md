# Supabase Edge Functions

## Purpose

This directory contains all the serverless Edge Functions deployed to Supabase for the AI Dungeon Master application. These functions handle backend logic, AI computations, interactions with external services (like LLMs), and database operations that are better suited for a server environment rather than the client-side.

## Structure and Important Subdirectories

Each subdirectory typically represents a distinct Edge Function with its own specific purpose:

- **`chat-ai/`**: Handles real-time chat interactions, possibly using an LLM for generating responses in a conversational context (distinct from core DM narrative).
- **`generate-campaign-description/`**: An AI-powered function to automatically generate compelling descriptions for new campaigns based on user inputs.
- **`get-secret/`**: A utility function to securely retrieve sensitive secrets (like API keys) from environment variables within the Supabase environment, making them available to other functions.
- **`rules-interpreter-execute/`**: (Likely) Executes logic related to interpreting and enforcing game rules, possibly interacting with an LLM or a predefined rules engine.

Common files within each function's directory:
- **`index.ts`**: The main entry point for the Edge Function.
- **`handler.ts` or similar**: Contains the core logic of the function.
- **`types.ts`**: TypeScript definitions specific to that function's inputs and outputs.
- **`*.test.ts`**: Unit or integration tests for the function.

## How Functions Interact

- Frontend clients (React application) invoke these Edge Functions using the Supabase client library (`supabase.functions.invoke()`).
- Functions like `chat-ai` make external API calls to LLMs (e.g., Google Gemini).
- `get-secret` is often called by other functions at their initialization to fetch necessary API keys.
- These functions interact with the Supabase database to read game state, save progress, store memories, etc.

## Notes

- Edge Functions are written in TypeScript and run in a Deno environment on Supabase.
- Each function is independently deployable and scalable.
- Ensure proper error handling and security (e.g., CORS headers, authentication checks) within each function.
- Refer to individual README.md files within each function's subdirectory for more detailed information.
- The `config.toml` file in this directory (and potentially in each function's folder) is used for Supabase function configuration.
