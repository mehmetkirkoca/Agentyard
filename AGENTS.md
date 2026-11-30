# Agentyard Development Rules

## UI Feature Verification & Testing Guardrails
- **Do Not Rely Solely on Logic Unit Tests for UI Features**: Passing Node.js unit tests for store/helper modules does not mean the UI button or modal works. Every interactive UI element (`button`, `input`, modal action) added to `index.html` and `renderer.ts` must have its full event handler path verified against the actual Electron renderer environment.
- **Verify Runtime API Compatibility in Renderer**: Before wiring a DOM event handler in `renderer.ts`, verify that every browser/Electron API it calls is supported in an Electron `BrowserWindow` with `contextIsolation` and CSP enabled (e.g., use inline DOM inputs or custom modals instead of unsupported blocking browser dialogs).
- **Test the Wiring, Not Just the Store**: When adding new UI actions or IPC flows, include tests that verify the renderer wiring and contract (`ipc-channels.test.ts`, DOM/handler tests, or static wiring assertions) so broken UI buttons cannot slip through a green test suite.
