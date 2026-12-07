import type { Failure } from './settingsApi'

export const HELPER_START_COMMAND = 'powershell -NoProfile -ExecutionPolicy Bypass -File guide\\scripts\\Start-ExplorerHelper.ps1'
export const N8N_START_COMMAND = 'guide\\scripts\\Start-LocalN8n.ps1'

export interface Described {
  message: string
  detail?: string
  /** a second try can help (offer Retry) */
  retry: boolean
  /** the sign-in is gone: the app should show the sign-in screen */
  authExpired?: boolean
}

/** Plain-language text for every backend error code in the contract. Never shows a raw code or a server message. */
export function describeFailure(f: Failure): Described {
  if (f.code === 'network' || f.code === 'timeout') {
    if (f.service === 'helper') return { message: 'The helper is not running', detail: `Start it on this PC, then try again: ${HELPER_START_COMMAND}`, retry: true }
    if (f.service === 'summarizer') return { message: 'The summarizer is not running', detail: `Start it (n8n) on this PC, then try again: ${N8N_START_COMMAND}`, retry: true }
    return { message: 'Could not reach the server', detail: 'Check your internet connection and try again.', retry: true }
  }
  switch (f.code) {
    case 'unauthorized': return { message: 'Your sign-in has ended', detail: 'Please sign in again.', retry: false, authExpired: true }
    case 'forbidden_origin': case 'forbidden_host': return { message: 'This page is not allowed to talk to the helper', detail: 'Open the app at http://localhost:5173 and try again.', retry: false }
    case 'not_allowed': return { message: 'Your account is not allowed to do this', detail: 'Ask the owner to add you to the allowed users.', retry: false }
    case 'folder_not_allowed': return { message: 'That folder cannot be summarized', detail: 'System folders, whole drives and network paths are off limits. Choose another folder.', retry: false }
    case 'folder_not_found': return { message: 'That folder is no longer on the disk', detail: 'Choose another folder, or run Indexing to refresh the index.', retry: false }
    case 'folder_not_indexed': return { message: 'That folder is not in the index yet', detail: 'Run Indexing first, then choose the folder again.', retry: false }
    case 'folder_overlaps': return { message: 'That folder contains a folder that is already set up', detail: 'Pick the folder that is already listed, or a folder inside it.', retry: false }
    case 'folder_not_extracted': return { message: 'The documents of that folder have not been read yet', detail: 'Reading them is the first step: try again.', retry: true }
    case 'nothing_to_do': return { message: 'Nothing to summarize', detail: 'Every document in that folder already has a summary.', retry: false }
    case 'already_running': return { message: 'Another job is already running', detail: 'Wait for it to finish, then try again.', retry: true }
    case 'bad_request': return { message: 'The request was not accepted', detail: 'Check the folder and try again.', retry: false }
    case 'unavailable': return { message: 'The service is busy or starting up', detail: 'Wait a moment and try again.', retry: true }
    case 'bad_response': return { message: 'The answer could not be read', detail: 'Try again; if it keeps happening, restart the helper.', retry: true }
    default: return { message: 'Something went wrong', detail: 'Please try again.', retry: true }
  }
}
