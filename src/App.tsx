import { useState } from 'react';
import { ImageLightbox } from './components/ImageLightbox.tsx';
import { RetrievePanel } from './components/RetrievePanel.tsx';
import { SendPanel } from './components/SendPanel.tsx';
import type { DropFileMeta, RetrievedDrop, WorkspaceMode } from './types.ts';

export default function App() {
  const [mode, setMode] = useState<WorkspaceMode>('send');
  const [activeDrop, setActiveDrop] = useState<RetrievedDrop | null>(null);
  const [lightboxFile, setLightboxFile] = useState<DropFileMeta | null>(null);

  const handleOpenRetrieved = (drop: RetrievedDrop) => {
    setActiveDrop(drop);
    setMode('retrieve');
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 sm:pt-9 pb-5 flex items-center justify-between gap-6">
        <button
          type="button"
          onClick={() => {
            setMode('send');
            setActiveDrop(null);
          }}
          className="font-display text-xl font-semibold tracking-tight text-[#18181b] hover:opacity-80 transition-opacity whitespace-nowrap shrink-0"
        >
          Passdrop
        </button>

        <div
          role="tablist"
          aria-label="Mode"
          className="inline-flex items-center p-1 rounded-xl bg-[#e7e7e2] border border-[#ddddD6]"
        >
          <button
            type="button"
            role="tab"
            id="tab-send"
            aria-selected={mode === 'send'}
            aria-controls="panel-workspace"
            onClick={() => setMode('send')}
            className={`px-4 sm:px-5 h-9 text-sm font-medium rounded-lg transition-all whitespace-nowrap shrink-0 ${
              mode === 'send'
                ? 'bg-white text-[#18181b] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'text-[#5c5c57] hover:text-[#18181b]'
            }`}
          >
            Send
          </button>
          <button
            type="button"
            role="tab"
            id="tab-retrieve"
            aria-selected={mode === 'retrieve'}
            aria-controls="panel-workspace"
            onClick={() => setMode('retrieve')}
            className={`px-4 sm:px-5 h-9 text-sm font-medium rounded-lg transition-all whitespace-nowrap shrink-0 ${
              mode === 'retrieve'
                ? 'bg-white text-[#18181b] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                : 'text-[#5c5c57] hover:text-[#18181b]'
            }`}
          >
            Retrieve
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 pb-12 flex flex-col">
        <section
          id="panel-workspace"
          role="tabpanel"
          aria-labelledby={mode === 'send' ? 'tab-send' : 'tab-retrieve'}
          className="bg-white border border-[#e3e3de] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.025),0_20px_50px_-16px_rgba(24,24,27,0.08)] overflow-hidden"
        >
          {mode === 'send' ? (
            <SendPanel onOpenRetrieved={handleOpenRetrieved} />
          ) : (
            <RetrievePanel
              activeDrop={activeDrop}
              onSetActiveDrop={setActiveDrop}
              onPreviewImage={setLightboxFile}
            />
          )}
        </section>
      </main>

      <ImageLightbox file={lightboxFile} onClose={() => setLightboxFile(null)} />
    </div>
  );
}
