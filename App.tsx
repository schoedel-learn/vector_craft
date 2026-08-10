/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { InputSection } from './components/InputSection';
import { SvgPreview } from './components/SvgPreview';
import { Header } from './components/Header';
import { HistoryModal } from './components/HistoryModal';
import { Footer } from './components/Footer';
import { AdminPanel } from './components/AdminPanel';
import { SpacesManager } from './components/SpacesManager';
import { AvatarSelector } from './components/AvatarSelector';
import { ApiKeySetup } from './components/ApiKeySetup';
import { generateSvgFromPrompt, PreviousSvgContext, ReferenceFile } from './services/geminiService';
import { getAvatarSvg } from './services/avatarService';
import { getStyleRefs, fetchStyleImagesForGemini } from './services/styleRefService';
import { GeneratedSvg, GenerationStatus, ApiError, Space, UserProfile, StyleSelection, AspectRatio } from './types';
import { auth, db, googleProvider } from './firebase';
import { storage } from './firebase';
import { signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged, User } from 'firebase/auth';
import { collection, query, where, orderBy, onSnapshot, doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { deleteObject, getBlob, ref as storageRef, uploadString } from 'firebase/storage';

const API_KEY_STORAGE_KEY = 'vectorcraft_gemini_api_key';
const FIRESTORE_SVG_CONTENT_LIMIT_BYTES = 750_000;
const STORAGE_SVG_DOWNLOAD_LIMIT_BYTES = 10 * 1024 * 1024;

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  code?: string;
  status?: number;
  serverResponse?: string | null;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
    providerInfo?: any[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const firebaseError = error as {
    code?: string;
    status?: number;
    serverResponse?: string | null;
    customData?: {
      serverResponse?: string | null;
    };
  };
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    code: firebaseError.code,
    status: firebaseError.status,
    serverResponse: firebaseError.serverResponse ?? firebaseError.customData?.serverResponse,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const getSvgByteSize = (content: string) => new TextEncoder().encode(content).byteLength;

const hydrateStoredSvg = async (svg: GeneratedSvg): Promise<GeneratedSvg> => {
  if (svg.content || !svg.contentStoragePath) return svg;

  const blob = await getBlob(storageRef(storage, svg.contentStoragePath), STORAGE_SVG_DOWNLOAD_LIMIT_BYTES);
  return {
    ...svg,
    content: await blob.text(),
  };
};

const App: React.FC = () => {
  const [status, setStatus] = useState<GenerationStatus>(GenerationStatus.IDLE);
  const [currentSvg, setCurrentSvg] = useState<GeneratedSvg | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [history, setHistory] = useState<GeneratedSvg[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [generationResetKey, setGenerationResetKey] = useState(0);
  const [selectedSpace, setSelectedSpace] = useState<Space | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [isAvatarSelectorOpen, setIsAvatarSelectorOpen] = useState(false);


  // BYOK: API key stored in localStorage
  const [geminiApiKey, setGeminiApiKey] = useState<string | null>(() => {
    return localStorage.getItem(API_KEY_STORAGE_KEY);
  });
  const [isApiKeyModalOpen, setIsApiKeyModalOpen] = useState(() => {
    return sessionStorage.getItem('isApiKeyModalOpen') === 'true';
  });

  useEffect(() => {
    sessionStorage.setItem('isApiKeyModalOpen', String(isApiKeyModalOpen));
  }, [isApiKeyModalOpen]);

  const handleSaveApiKey = async (key: string) => {
    if (key) {
      localStorage.setItem(API_KEY_STORAGE_KEY, key);
      setGeminiApiKey(key);
      if (user) {
        try {
          await setDoc(doc(db, 'users', user.uid), { geminiApiKey: key }, { merge: true });
        } catch (e) {
          console.error("Failed to save API key to profile", e);
        }
      }
    } else {
      localStorage.removeItem(API_KEY_STORAGE_KEY);
      setGeminiApiKey(null);
      if (user) {
        try {
          await setDoc(doc(db, 'users', user.uid), { geminiApiKey: null }, { merge: true });
        } catch (e) {
          console.error("Failed to remove API key from profile", e);
        }
      }
    }
    setIsApiKeyModalOpen(false);
  };

  useEffect(() => {
    // Handle the result of a redirect-based sign-in (fallback from popup)
    getRedirectResult(auth).catch((error) => {
      console.error("Redirect sign-in failed", error);
      setLoginError(error?.message || "Sign-in failed. Please try again.");
    });
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthReady(true);
      
      if (currentUser) {
        // Listen to user profile
        const userDocRef = doc(db, 'users', currentUser.uid);
        onSnapshot(userDocRef, (docSnap) => {
          if (docSnap.exists()) {
            const data = docSnap.data();
            const profile: UserProfile = {
              uid: currentUser.uid,
              email: currentUser.email || '',
              avatarConfig: data.avatarConfig,
              isUnlimited: data.role === 'admin',
              geminiApiKey: data.geminiApiKey
            };
            
            // Add generated SVG to profile for UI
            if (profile.avatarConfig) {
              (profile as any).avatarSvg = getAvatarSvg(profile.avatarConfig.style, profile.avatarConfig.seed);
            }
            
            setUserProfile(profile);

            // Sync API Key
            const localKey = localStorage.getItem(API_KEY_STORAGE_KEY);
            if (data.geminiApiKey && data.geminiApiKey !== localKey) {
              localStorage.setItem(API_KEY_STORAGE_KEY, data.geminiApiKey);
              setGeminiApiKey(data.geminiApiKey);
            } else if (!data.geminiApiKey && localKey) {
              setDoc(doc(db, 'users', currentUser.uid), { geminiApiKey: localKey }, { merge: true }).catch(e => console.error(e));
            }
          }
        });

        setDoc(doc(db, 'users', currentUser.uid), { role: 'user' }, { merge: true }).catch(e => {
          console.error("Failed to bootstrap user role", e);
        });
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!isAuthReady || !user) {
      setHistory([]);
      return;
    }

    const path = `users/${user.uid}/svgs`;
    const q = query(
      collection(db, path),
      orderBy('timestamp', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const svgs: GeneratedSvg[] = [];
      snapshot.forEach((doc) => {
        svgs.push({ id: doc.id, content: '', ...doc.data() } as GeneratedSvg);
      });

      Promise.all(svgs.map(hydrateStoredSvg))
        .then(setHistory)
        .catch((error) => {
          console.error("Failed to load SVG history content:", error);
          setHistory(svgs);
        });
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    });

    return () => unsubscribe();
  }, [user, isAuthReady]);

  const handleLogin = async () => {
    setLoginError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      if (error?.code === 'auth/popup-blocked' || error?.code === 'auth/popup-cancelled-by-user') {
        // Fall back to redirect-based sign-in when popup is blocked
        try {
          await signInWithRedirect(auth, googleProvider);
        } catch (redirectError: any) {
          console.error("Redirect sign-in failed", redirectError);
          setLoginError(redirectError?.message || "Sign-in failed. Please try again.");
        }
      } else {
        console.error("Login failed", error);
        setLoginError(error?.message || "Sign-in failed. Please try again.");
      }
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  const handleSaveAvatar = async (config: { style: string; seed: string }) => {
    if (!user) return;
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        avatarConfig: config
      });
    } catch (error) {
      console.error("Error updating avatar:", error);
    }
  };

  const isUnlimited = user?.email === 'schoedelb@gmail.com' || userProfile?.isUnlimited;
  const isClient = true; // Everyone acts as a client since they provide their own API key
  
  const RECENT_LIMIT = 100;
  const HOURS_LIMIT = 72;
  const limitTime = Date.now() - (HOURS_LIMIT * 60 * 60 * 1000);
  const recentGenerationsCount = history.filter(svg => svg.timestamp > limitTime).length;
  const generationsLeft = isUnlimited ? Infinity : Math.max(0, RECENT_LIMIT - recentGenerationsCount);

  const handleGenerate = async (
    prompt: string,
    styleSelection?: StyleSelection,
    aspectRatio?: AspectRatio,
    animated: boolean = true,
    usePreviousResult: boolean = false
  ) => {
    if (!user) {
      setError({
        message: "Sign In Required",
        details: "Please sign in to generate vector art."
      });
      setStatus(GenerationStatus.ERROR);
      return;
    }

    if (!geminiApiKey) {
      setError({
        message: "API Key Required",
        details: "Please add your Gemini API key to start generating."
      });
      setStatus(GenerationStatus.ERROR);
      return;
    }

    if (!isUnlimited && generationsLeft <= 0) {
      setError({
        message: "Generation Limit Reached",
        details: `You have reached your limit of ${RECENT_LIMIT} generations per ${HOURS_LIMIT} hours. Please try again later.`
      });
      setStatus(GenerationStatus.ERROR);
      return;
    }

    setStatus(GenerationStatus.LOADING);
    setError(null);

    const selectedFileForRequest = selectedFile;
    const referenceUrlForRequest = referenceUrl.trim();
    const spaceIdForRequest = selectedSpace?.id;
    const spacePromptForRequest = selectedSpace?.prompt;
    const spaceKnowledgeForRequest = selectedSpace?.knowledge;
    const previousSvgContextForRequest: PreviousSvgContext | undefined =
      usePreviousResult && currentSvg
        ? { prompt: currentSvg.prompt, content: currentSvg.content }
        : undefined;

    setCurrentSvg(null);

    setSelectedFile(null);
    setReferenceUrl('');
    setGenerationResetKey((key) => key + 1);

    try {
      let reference: ReferenceFile | undefined = undefined;
      
      if (selectedFileForRequest) {
        if (selectedFileForRequest.type === 'image/svg+xml' || selectedFileForRequest.name.endsWith('.svg')) {
          const text = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsText(selectedFileForRequest);
          });
          reference = { type: 'text', mimeType: 'text/plain', data: text };
        } else if (selectedFileForRequest.type.startsWith('image/') || selectedFileForRequest.type === 'application/pdf') {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const result = reader.result as string;
              resolve(result.split(',')[1]); // Remove data:image/...;base64,
            };
            reader.onerror = reject;
            reader.readAsDataURL(selectedFileForRequest);
          });
          reference = {
            type: selectedFileForRequest.type === 'application/pdf' ? 'pdf' : 'image',
            mimeType: selectedFileForRequest.type,
            data: base64
          };
        } else if (selectedFileForRequest.name.endsWith('.docx')) {
          const arrayBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as ArrayBuffer);
            reader.onerror = reject;
            reader.readAsArrayBuffer(selectedFileForRequest);
          });
          const mammoth = await import('mammoth');
          const result = await mammoth.extractRawText({ arrayBuffer });
          reference = { type: 'text', mimeType: 'text/plain', data: result.value };
        } else {
          const text = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsText(selectedFileForRequest);
          });
          reference = { type: 'text', mimeType: selectedFileForRequest.type, data: text };
        }
      }

      // Fetch visual style reference images, if a style is active and has them
      let styleReferences: ReferenceFile[] = [];
      if (styleSelection) {
        try {
          const styleRefDoc = await getStyleRefs(styleSelection);
          if (styleRefDoc && styleRefDoc.imageUrls.length > 0) {
            styleReferences = await fetchStyleImagesForGemini(styleRefDoc);
          }
        } catch (e) {
          console.warn('Style refs fetch failed (non-fatal), proceeding without visual context', e);
        }
      }

      const svgContent = await generateSvgFromPrompt(
        geminiApiKey,
        prompt, 
        reference, 
        referenceUrlForRequest,
        spacePromptForRequest,
        spaceKnowledgeForRequest,
        styleReferences,
        aspectRatio,
        animated,
        previousSvgContextForRequest
      );
      
      // Validate the generated SVG content before resetting the next prompt context.
      const parser = new DOMParser();
      const svgDoc = parser.parseFromString(svgContent, "image/svg+xml");
      const parserError = svgDoc.querySelector("parsererror");
      const isSvg = svgDoc.documentElement.tagName.toLowerCase() === 'svg';

      if (parserError || !isSvg) {
        throw new Error("The AI generated invalid SVG code. Please try a different prompt or try again.");
      }

      const id = crypto.randomUUID();
      const timestamp = Date.now();
      
      const newSvg: GeneratedSvg = {
        id,
        content: svgContent,
        prompt: prompt,
        timestamp,
        spaceId: spaceIdForRequest
      };
      
      setCurrentSvg(newSvg);
      setStatus(GenerationStatus.SUCCESS);


      if (user) {
        const path = `users/${user.uid}/svgs/${id}`;
        try {
          const contentSize = getSvgByteSize(svgContent);
          const svgDoc: {
            uid: string;
            prompt: string;
            timestamp: number;
            spaceId: string | null;
            contentSize: number;
            content?: string;
            contentStoragePath?: string;
          } = {
            uid: user.uid,
            prompt,
            timestamp,
            spaceId: spaceIdForRequest || null,
            contentSize,
          };

          if (contentSize <= FIRESTORE_SVG_CONTENT_LIMIT_BYTES) {
            svgDoc.content = svgContent;
          } else {
            const contentStoragePath = `users/${user.uid}/svgs/${id}.svg`;
            await uploadString(
              storageRef(storage, contentStoragePath),
              svgContent,
              'raw',
              { contentType: 'image/svg+xml; charset=utf-8' }
            );
            svgDoc.contentStoragePath = contentStoragePath;
          }

          await setDoc(doc(db, `users/${user.uid}/svgs`, id), svgDoc);
        } catch (dbError) {
          handleFirestoreError(dbError, OperationType.CREATE, path);
        }
      }
    } catch (err: any) {
      setStatus(GenerationStatus.ERROR);
      setError({
        message: "Generation Failed",
        details: err.message || "An unexpected error occurred while contacting Gemini."
      });
    }
  };

  const handleSaveToSpace = async (svgId: string, spaceId: string) => {
    if (!user) return;
    try {
      const svgRef = doc(db, `users/${user.uid}/svgs`, svgId);
      await updateDoc(svgRef, { spaceId });
      
      // Update local state if needed
      if (currentSvg && currentSvg.id === svgId) {
        setCurrentSvg({ ...currentSvg, spaceId });
      }
    } catch (error) {
      console.error("Error saving to space:", error);
    }
  };

  const handleDeleteSvg = async (svgId: string) => {
    if (user) {
      try {
        await deleteDoc(doc(db, `users/${user.uid}/svgs`, svgId));
        const svg = currentSvg?.id === svgId ? currentSvg : history.find((item) => item.id === svgId);
        const contentStoragePath = svg?.contentStoragePath || `users/${user.uid}/svgs/${svgId}.svg`;
        if (contentStoragePath) {
          await deleteObject(storageRef(storage, contentStoragePath)).catch((error) => {
            console.warn("Could not delete SVG storage object:", error);
          });
        }
      } catch (error) {
        console.error("Error deleting graphic:", error);
      }
    }
    setCurrentSvg(null);
  };

  const handleKeepSvg = () => {
    setCurrentSvg(null);
  };

  // Show the API key setup screen if logged in but no key is set
  const needsApiKey = user && !geminiApiKey;

  return (
    <div className="min-h-screen bg-[#101A28] text-base-50 font-sans selection:bg-brand-500/30 flex flex-col">
      <Header 
        user={user} 
        userProfile={userProfile}
        onLogin={handleLogin} 
        onLogout={handleLogout} 
        onOpenHistory={() => setIsHistoryOpen(true)} 
        onOpenAvatarSelector={() => setIsAvatarSelectorOpen(true)}
        isUnlimited={isUnlimited}
        onOpenAdminPanel={() => setIsAdminPanelOpen(true)}
        onLogoClick={() => setSelectedSpace(null)}
        hasApiKey={!!geminiApiKey}
        onManageApiKey={() => setIsApiKeyModalOpen(true)}
      />
      
      <main className="flex-1 pb-20 pt-8">
        {needsApiKey ? (
          <ApiKeySetup onSave={handleSaveApiKey} />
        ) : (
          <>
            <div className="max-w-2xl mx-auto px-4">
              {isClient && user && (
                <SpacesManager 
                  userId={user.uid} 
                  selectedSpaceId={selectedSpace?.id || null} 
                  onSelectSpace={setSelectedSpace} 
                  apiKey={geminiApiKey || ''}
                />
              )}
            </div>

            <InputSection 
              onGenerate={handleGenerate} 
              status={status} 
              resetKey={generationResetKey}
              user={user}
              generationsLeft={generationsLeft}
              isUnlimited={isUnlimited}
              isClient={isClient}
              hoursLimit={HOURS_LIMIT}
              totalLimit={RECENT_LIMIT}
              hasPreviousResult={!!currentSvg}
              selectedFile={selectedFile}
              onFileSelect={setSelectedFile}
              referenceUrl={referenceUrl}
              onReferenceUrlChange={setReferenceUrl}
              onLogin={handleLogin}
            />

            {loginError && (
              <div className="max-w-2xl mx-auto mt-4 px-4">
                <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4 flex items-start gap-3 text-red-200">
                  <AlertCircle size={20} className="text-red-400 flex-shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <h4 className="font-semibold text-red-400 font-display">Sign-in Failed</h4>
                    <p className="text-sm text-red-300/70 mt-1">{loginError}</p>
                  </div>
                  <button
                    onClick={() => setLoginError(null)}
                    className="text-red-400 hover:text-red-300 transition-colors flex-shrink-0"
                    title="Dismiss"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
            )}
            
            {status === GenerationStatus.ERROR && error && (
              <div className="max-w-2xl mx-auto mt-8 px-4">
                <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4 flex items-start gap-3 text-red-200">
                  <AlertCircle size={20} className="text-red-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-semibold text-red-400 font-display">{error.message}</h4>
                    <p className="text-sm text-red-300/70 mt-1">{error.details}</p>
                  </div>
                </div>
              </div>
            )}

            {status === GenerationStatus.SUCCESS && currentSvg && (
              <SvgPreview 
                data={currentSvg} 
                selectedSpace={selectedSpace}
                onSaveToSpace={handleSaveToSpace}
                onDelete={handleDeleteSvg}
                onKeep={handleKeepSvg}
              />
            )}
            
            {/* Empty State / Placeholder */}
            {status === GenerationStatus.IDLE && (
              <div className="max-w-2xl mx-auto mt-16 text-center px-4 opacity-50 pointer-events-none select-none">
                 <div className="inline-flex items-center justify-center w-32 h-32 rounded-full bg-base-800/50 border border-white/5 mb-4">
                    <svg className="w-12 h-12 text-base-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
                       <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                       <circle cx="8.5" cy="8.5" r="1.5" />
                       <polyline points="21 15 16 10 5 21" />
                    </svg>
                 </div>
                 <p className="text-base-400 text-sm">Generated artwork will appear here</p>
              </div>
            )}
          </>
        )}
      </main>

      <Footer />

      <HistoryModal 
        isOpen={isHistoryOpen} 
        onClose={() => setIsHistoryOpen(false)} 
        history={history} 
        onRegenerate={handleGenerate} 
      />

      <AdminPanel 
        isOpen={isAdminPanelOpen} 
        onClose={() => setIsAdminPanelOpen(false)} 
        userId={user?.uid || ''}
      />

      <AvatarSelector 
        isOpen={isAvatarSelectorOpen}
        onClose={() => setIsAvatarSelectorOpen(false)}
        currentConfig={userProfile?.avatarConfig}
        onSave={handleSaveAvatar}
      />

      {/* API Key management modal (for updating/removing an existing key) */}
      {isApiKeyModalOpen && (
        <ApiKeySetup 
          isModal 
          currentKey={geminiApiKey} 
          onSave={handleSaveApiKey} 
          onClose={() => setIsApiKeyModalOpen(false)} 
        />
      )}

      {/* Promo chip: Schoedel Design (conversion — visible on load) */}
      <div id="sd-chip" style={{ position: 'fixed', bottom: 14, right: 14, zIndex: 99999, maxWidth: 290, background: '#0f172a', color: '#f8fafc', border: '1px solid rgba(255,255,255,0.16)', borderTop: '3px solid #38bdf8', borderRadius: 14, padding: 16, font: '13px/1.55 Inter, system-ui, sans-serif', boxShadow: '0 8px 28px rgba(0,0,0,0.35)' }}>
        <div style={{ fontSize: '10.5px', fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#38bdf8', marginBottom: 6 }}>Built by Schoedel Design</div>
        <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.3, marginBottom: 6 }}>AI visuals, without the designer queue.</div>
        <div style={{ color: '#cbd5e1', marginBottom: 10 }}>Vector AI is ours. We build tools like this for teams — custom apps, AI generation, and brand asset pipelines.</div>
        <a href="https://schoedeldesign.ai/#contact" target="_blank" rel="noopener noreferrer" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, background: '#3b82f6', color: '#fff', textDecoration: 'none', borderRadius: 10, fontWeight: 700, fontSize: 14 }}>Talk to Schoedel Design</a>
        <div style={{ marginTop: 10, fontSize: 12, lineHeight: 1.7, color: '#cbd5e1' }}>
          Also: <a href="https://proset.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>Proset AI</a> ·{' '}
          <a href="https://md.schoedeldesign.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>MarkFlow</a> ·{' '}
          <a href="https://hosty.schoedeldesign.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>Hosty</a> ·{' '}
          <a href="https://ui.schoedeldesign.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>Open WebUI</a> ·{' '}
          <a href="https://n8n.schoedeldesign.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>n8n</a> ·{' '}
          <a href="https://linux.schoedeldesign.ai" style={{ color: '#e2e8f0', textDecoration: 'none', fontWeight: 500 }}>Linux Glossary</a>
        </div>
        <div style={{ marginTop: 6, fontSize: 12 }}><a href="https://schoedeldesign.ai/infrastructure/" style={{ color: '#93c5fd', textDecoration: 'none', fontWeight: 600 }}>See our open source stack →</a></div>
      </div>
    </div>
  );
};

export default App;
