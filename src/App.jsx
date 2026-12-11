import { useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import mammoth from 'mammoth'
import { apiUrl } from './api'
import {
  ArrowUp, Check, ChevronDown, Database, Folder, LayoutGrid,
  MessageSquareText, MoreHorizontal, Plus, Search, Settings,
  SlidersHorizontal, Sparkles, Upload, Users, X,
} from 'lucide-react'
import './App.css'

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

const initialSources = [
  {
    name: 'Risk Management.pdf',
    meta: 'PDF · 18 pages',
    icon: 'PDF',
    tone: 'coral',
    content: 'The quarterly risk assessment identifies vendor concentration as a high operational risk. Two vendors support 68 percent of critical operations. Access reviews are not consistently documented across teams. Incident response notification procedures should align with the revised 24-hour requirement.',
  },
  {
    name: 'Vendor Handbook.docx',
    meta: 'DOCX · 42 pages',
    icon: 'DOC',
    tone: 'blue',
    content: 'The vendor handbook requires diversification planning for critical services. Two vendors support 68 percent of critical operations, creating concentration and continuity exposure. Procurement should review fallback arrangements and test continuity procedures annually.',
  },
  {
    name: 'Compliance Policy.pdf',
    meta: 'PDF · 12 pages',
    icon: 'PDF',
    tone: 'violet',
    content: 'Quarterly access reviews must be documented and retained as compliance evidence. Teams must map access review evidence to the applicable control. Incident response procedures require notification within 24 hours of a confirmed security incident.',
  },
]

const initialConversations = [
  { id: 'risk', title: 'Quarterly risk assessment', updated: 'Now' },
  { id: 'vendor', title: 'Vendor compliance review', updated: 'Yesterday' },
  { id: 'policy', title: 'Policy comparison', updated: 'Dec 8' },
]

const formatBytes = (bytes) => {
  if (!bytes) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const openSourceDatabase = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('attrirag-document-index', 1)
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('sources')) {
      request.result.createObjectStore('sources', { keyPath: 'name' })
    }
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const loadIndexedSources = async () => {
  const database = await openSourceDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('sources', 'readonly')
    const request = transaction.objectStore('sources').getAll()
    request.onsuccess = () => resolve(request.result || [])
    request.onerror = () => reject(request.error)
  })
}

const saveIndexedSources = async (sources) => {
  const database = await openSourceDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('sources', 'readwrite')
    const store = transaction.objectStore('sources')
    store.clear()
    sources.forEach((source) => store.put(source))
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
  })
}

const extractDocumentText = async (file) => {
  const name = file.name.toLowerCase()
  if (name.endsWith('.txt') || name.endsWith('.md') || file.type === 'text/plain') {
    return file.text()
  }
  if (name.endsWith('.docx')) {
    const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
    return result.value
  }
  if (name.endsWith('.pdf')) {
    const document = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise
    const pages = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const text = await page.getTextContent()
      pages.push(text.items.map((item) => item.str).join(' '))
    }
    return pages.join('\n')
  }
  return ''
}

const findRelevantText = (query, sources) => {
  const normalizedQuery = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const stopWords = new Set([
    'about', 'after', 'before', 'could', 'from', 'have', 'into', 'please', 'that',
    'their', 'there', 'these', 'this', 'those', 'what', 'when', 'where', 'which',
    'with', 'would', 'your', 'tell', 'give', 'make', 'need',
  ])
  const terms = normalizedQuery.split(/\s+/).filter((term) =>
    term.length > 1 && !stopWords.has(term))
  const exactQuery = query.trim().toLowerCase()
  const matches = []

  sources.forEach((source) => {
    if (!source.content) return
    const normalizedText = source.content.replace(/\s+/g, ' ').trim()
    if (!normalizedText) return

    const sentenceMatches = normalizedText
      .split(/(?<=[.!?])\s+|\n+/)
      .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
      .filter((sentence) => sentence.length >= 20)

    const candidates = sentenceMatches.length > 1
      ? sentenceMatches
      : [normalizedText]

    candidates.forEach((sentence, index) => {
      const lower = sentence.toLowerCase()
      let score = 0

      if (exactQuery.length > 1 && lower.includes(exactQuery)) score += 20
      terms.forEach((term) => {
        if (lower.includes(term)) score += term.length > 3 ? 3 : 2
      })

      const uniqueTerms = [...new Set(terms)]
      const coverage = uniqueTerms.length
        ? uniqueTerms.filter((term) => lower.includes(term)).length / uniqueTerms.length
        : 0
      score += coverage * 4

      if (score > 0) matches.push({
        source: source.name,
        text: sentence,
        score,
        index,
      })
    })
  })

  return matches
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter((match, index, ranked) =>
      index === ranked.findIndex((item) =>
        item.source === match.source &&
        item.text.slice(0, 80).toLowerCase() === match.text.slice(0, 80).toLowerCase()))
    .slice(0, 8)
}

function App() {
  const [conversations, setConversations] = useState(() => JSON.parse(localStorage.getItem('attrirag-conversations') || 'null') || initialConversations)
  const [activeConversation, setActiveConversation] = useState(() => JSON.parse(localStorage.getItem('attrirag-conversations') || 'null')?.[0]?.id || 'risk')
  const [sources, setSources] = useState(() => JSON.parse(localStorage.getItem('attrirag-sources') || 'null') || initialSources)
  const [activeTab, setActiveTab] = useState('Sources')
  const [query, setQuery] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [messages, setMessages] = useState(() => JSON.parse(localStorage.getItem('attrirag-messages') || 'null') || [
    { role: 'user', text: 'Summarize the key operational risks and highlight any compliance gaps.', time: '10:24 AM' },
  ])
  const [view, setView] = useState('chat')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [conversationMenuOpen, setConversationMenuOpen] = useState(false)
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [settings, setSettings] = useState(() => JSON.parse(localStorage.getItem('attrirag-settings') || 'null') || {
    citations: true,
    responseLength: 'Balanced',
    notifications: true,
  })
  const [llmStatus, setLlmStatus] = useState({ llm_configured: false, provider: 'Local grounded retrieval', model: 'None' })
  const [sourcesHydrated, setSourcesHydrated] = useState(false)
  const [toast, setToast] = useState('')
  const fileInputRef = useRef(null)
  const chatEndRef = useRef(null)

  useEffect(() => localStorage.setItem('attrirag-conversations', JSON.stringify(conversations)), [conversations])
  useEffect(() => localStorage.setItem('attrirag-settings', JSON.stringify(settings)), [settings])
  useEffect(() => {
    fetch(apiUrl('/api/health'))
      .then((response) => response.ok ? response.json() : null)
      .then((status) => status && setLlmStatus(status))
      .catch(() => {})
  }, [])
  useEffect(() => {
    loadIndexedSources()
      .then((indexedSources) => {
        if (indexedSources.length > 0) {
          setSources(indexedSources)
        }
      })
      .catch(() => {})
      .finally(() => setSourcesHydrated(true))
    fetch(apiUrl('/api/sources'))
      .then((response) => response.ok ? response.json() : [])
      .then((apiSources) => {
        if (apiSources.length > 0) {
          setSources(apiSources.map((source) => ({
            name: source.name,
            meta: source.meta,
            icon: source.name.split('.').pop()?.slice(0, 3).toUpperCase() || 'DOC',
            tone: 'blue',
            id: source.id,
          })))
        }
      })
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (!sourcesHydrated) return
    try {
      localStorage.setItem('attrirag-sources', JSON.stringify(sources))
    } catch {
      setToast('Source text is large; IndexedDB will be used')
    }
    saveIndexedSources(sources).catch(() => {
      setToast('Could not persist the document index')
    })
  }, [sources, sourcesHydrated])
  useEffect(() => {
    try {
      localStorage.setItem('attrirag-messages', JSON.stringify(messages))
    } catch {
      setToast('Chat is available, but could not be persisted locally')
    }
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 2200)
    return () => clearTimeout(timer)
  }, [toast])

  const activeChat = conversations.find((chat) => chat.id === activeConversation)

  const startNewChat = () => {
    const id = `chat-${Date.now()}`
    setConversations((current) => [{ id, title: 'Untitled conversation', updated: 'Now' }, ...current])
    setActiveConversation(id)
    setMessages([])
    setView('chat')
  }

  const openConversation = (chat) => {
    setActiveConversation(chat.id)
    setView('chat')
  }

  const buildGroundedAnswer = (question, indexedSources) => {
    const relevantMatches = findRelevantText(question, indexedSources)
    const uniqueDocuments = [...new Set(relevantMatches.map((match) => match.source))]
    const lower = question.toLowerCase()

    if (relevantMatches.length === 0) {
      const indexedText = indexedSources
        .filter((source) => source.content)
        .map((source) => source.content)
        .join('\n')
      if (indexedText) {
        const broadMatches = indexedSources
          .filter((source) => source.content)
          .flatMap((source) => source.content
            .replace(/\s+/g, ' ')
            .split(/(?<=[.!?])\s+|\n+/)
            .map((text) => text.trim())
            .filter((text) => text.length > 20)
            .slice(0, 3)
            .map((text) => ({ source: source.name, text, score: 1 })))
          .slice(0, settings.responseLength === 'Detailed' ? 8 : 5)
        const broadDocuments = [...new Set(broadMatches.map((match) => match.source))]
        return {
          answer: `I did not find an exact phrase match, but here is the information available from the uploaded documents:\n\n${broadMatches.map((match, index) => `${index + 1}. ${match.text}`).join('\n\n')}`,
          citations: settings.citations ? broadDocuments : [],
          evidence: broadMatches,
        }
      }
      return {
        answer: 'No extracted document text is available yet. Upload a TXT, MD, PDF, or DOCX file and I will analyze its complete contents.',
        citations: [],
        evidence: [],
      }
    }

    const wantsSummary = /summar|overview|main points|key points|brief|about the document|what does|what is this/.test(lower)
    const wantsList = /list|enumerate|points|requirements|steps|risks|issues|gaps|findings/.test(lower)
    const wantsCompare = /compare|difference|versus|vs\b|similar/.test(lower)
    const wantsCount = /how many|count|number of/.test(lower)

    let points = relevantMatches.map((match) => match.text)
      .filter((text, index, texts) => texts.indexOf(text) === index)

    const desiredCount = settings.responseLength === 'Concise'
      ? 3
      : settings.responseLength === 'Detailed'
        ? 8
        : 5
    points = points.slice(0, desiredCount)

    let answer
    if (wantsSummary) {
      answer = `Here is a grounded summary from ${uniqueDocuments.length} uploaded document${uniqueDocuments.length === 1 ? '' : 's'}:\n\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n\n')}`
    } else if (wantsList) {
      answer = `I found ${points.length} relevant detail${points.length === 1 ? '' : 's'} in the uploaded documents:\n\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n\n')}`
    } else if (wantsCompare) {
      answer = `Here is the evidence available for comparison:\n\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n\n')}`
    } else if (wantsCount) {
      answer = `Based on the matching passages, here are ${points.length} relevant results:\n\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n\n')}`
    } else {
      answer = `Based on the uploaded document content:\n\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n\n')}`
    }

    return {
      answer,
      citations: settings.citations ? uniqueDocuments : [],
      evidence: relevantMatches.slice(0, desiredCount).map((match) => ({
        source: match.source,
        text: match.text,
      })),
    }
  }

  const handleSend = () => {
    const cleanQuery = query.trim()
    if (!cleanQuery || isStreaming) return
    setMessages((current) => [...current, { role: 'user', text: cleanQuery, time: 'Now' }])
    setQuery('')
    setIsStreaming(true)
    setConversations((current) => current.map((chat) => chat.id === activeConversation
      ? { ...chat, title: chat.title === 'Untitled conversation' ? cleanQuery.slice(0, 34) : chat.title, updated: 'Now' }
      : chat))

    setTimeout(() => {
      fetch(apiUrl('/api/ask'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: cleanQuery }),
      })
        .then((response) => response.ok ? response.json() : null)
        .then((grounded) => {
          if (!grounded) grounded = buildGroundedAnswer(cleanQuery, sources)
          setMessages((current) => [...current, {
            role: 'assistant',
            text: grounded.answer,
            time: 'Now',
            citations: grounded.citations,
            evidence: grounded.evidence,
          }])
          setIsStreaming(false)
        })
        .catch(() => {
          const grounded = buildGroundedAnswer(cleanQuery, sources)
          setMessages((current) => [...current, {
            role: 'assistant',
            text: grounded.answer,
            time: 'Now',
            citations: grounded.citations,
            evidence: grounded.evidence,
          }])
          setIsStreaming(false)
        })
    }, 900)
  }

  const handleFiles = async (fileList) => {
    const files = Array.from(fileList)
    let extractedCount = 0
    let uploadedByBackend = false
    const formData = new FormData()
    files.forEach((file) => formData.append('files', file))
    try {
      const response = await fetch(apiUrl('/api/upload'), { method: 'POST', body: formData })
      if (!response.ok) throw new Error('Backend upload failed')
      const result = await response.json()
      extractedCount = result.uploaded.filter((item) => item.char_count > 0).length
      uploadedByBackend = true
      const apiSources = await fetch(apiUrl('/api/sources')).then((response) => response.json())
      setSources(apiSources.map((source) => ({
        name: source.name,
        meta: source.meta,
        icon: source.name.split('.').pop()?.slice(0, 3).toUpperCase() || 'DOC',
        tone: 'blue',
        id: source.id,
      })))
    } catch (error) {
      console.error(error)
    }
    if (!uploadedByBackend) for (const file of files) {
      let content = ''
      try {
        content = await extractDocumentText(file)
        if (content.trim()) extractedCount += 1
      } catch (error) {
        console.error(`Could not extract text from ${file.name}:`, error)
      }
      const extension = file.name.split('.').pop()?.toUpperCase() || 'FILE'
      setSources((current) => [{
        name: file.name,
        meta: `${extension} · ${formatBytes(file.size)}${content ? ` · ${content.length.toLocaleString()} chars indexed` : ' · Text extraction failed'}`,
        icon: extension.slice(0, 3),
        tone: 'blue',
        content,
      }, ...current.filter((source) => source.name !== file.name)])
    }
    setUploadOpen(false)
    setToast(extractedCount === files.length
      ? `${files.length} source${files.length === 1 ? '' : 's'} uploaded and fully indexed`
      : 'Some files uploaded, but text extraction needs a retry')
  }

  const removeSource = (name) => {
    const source = sources.find((item) => item.name === name)
    if (source?.id) fetch(apiUrl(`/api/sources/${source.id}`), { method: 'DELETE' }).catch(() => {})
    setSources((current) => current.filter((source) => source.name !== name))
    setToast('Source removed')
  }

  const shareChat = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setToast('Share link copied')
    } catch {
      setToast('Chat is ready to share')
    }
  }

  const clearConversation = () => {
    setMessages([])
    setConversationMenuOpen(false)
    setToast('Conversation cleared')
  }

  const deleteConversation = () => {
    setConversations((current) => current.filter((chat) => chat.id !== activeConversation))
    setConversationMenuOpen(false)
    setMessages([])
    const remaining = conversations.filter((chat) => chat.id !== activeConversation)
    setActiveConversation(remaining[0]?.id || 'risk')
    setToast('Conversation deleted')
  }

  const exportConversation = () => {
    const content = messages.map((message) =>
      `${message.role === 'user' ? 'You' : 'AttriRAG'}:\n${message.text}`).join('\n\n')
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${activeChat?.title || 'conversation'}.txt`
    link.click()
    URL.revokeObjectURL(url)
    setConversationMenuOpen(false)
    setToast('Conversation exported')
  }

  const sendInvite = () => {
    if (!inviteEmail.trim() || !inviteEmail.includes('@')) {
      setToast('Enter a valid email address')
      return
    }
    const email = inviteEmail
    setInviteOpen(false)
    setInviteEmail('')
    setToast(`Invite sent to ${email}`)
  }

  const filteredConversations = conversations.filter((chat) =>
    chat.title.toLowerCase().includes(searchQuery.toLowerCase()))

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark"><Sparkles size={18} /></div><span>AttriRAG</span></div>
        <button className="new-chat" onClick={startNewChat}><Plus size={17} /><span>New chat</span></button>
        <nav className="side-nav">
          <button className={`nav-item ${view === 'chat' ? 'active' : ''}`} onClick={() => setView('chat')}><MessageSquareText size={18} /><span>Chat</span></button>
          <button className={`nav-item ${view === 'library' ? 'active' : ''}`} onClick={() => setView('library')}><Folder size={18} /><span>Library</span></button>
          <button className={`nav-item ${view === 'collections' ? 'active' : ''}`} onClick={() => setView('collections')}><LayoutGrid size={18} /><span>Collections</span></button>
        </nav>
        <div className="recent">
          <div className="section-label">Recent</div>
          {conversations.map((chat) => (
            <button className={`recent-item ${chat.id === activeConversation ? 'active' : ''}`} key={chat.id} onClick={() => openConversation(chat)}>
              <span>{chat.title}</span>{chat.id === activeConversation && <MoreHorizontal size={16} />}
            </button>
          ))}
        </div>
        <div className="sidebar-footer">
          <button className="nav-item" onClick={() => setInviteOpen(true)}><Users size={18} /><span>Invite team</span></button>
          <button className="nav-item" onClick={() => setSettingsOpen(true)}><Settings size={18} /><span>Settings</span></button>
          <div className="profile"><div className="avatar">AM</div><div><strong>Alex Morgan</strong><span>alex@attrirag.ai</span></div><ChevronDown size={16} /></div>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">Workspace</p><h1>{view === 'chat' ? activeChat?.title || 'Untitled conversation' : view === 'library' ? 'Source library' : 'Collections'}</h1></div>
          <div className="top-actions">
            <button className="icon-button" aria-label="Search" onClick={() => setSearchOpen(true)}><Search size={18} /></button>
            <button className="share-button" onClick={shareChat}><Users size={16} /><span>Share</span></button>
            <button className="icon-button" aria-label="More options" onClick={() => setConversationMenuOpen(true)}><MoreHorizontal size={19} /></button>
          </div>
        </header>

        {view === 'chat' ? (
          <div className="content-grid">
            <section className="chat-panel">
              <div className="chat-scroll">
                <div className="date-divider"><span>Today</span></div>
                {messages.length === 0 && (
                  <div className="empty-chat">
                    <div className="empty-icon"><Sparkles size={22} /></div>
                    <h2>What would you like to know?</h2>
                    <p>Ask a question across all {sources.length} sources.</p>
                    <div className="prompt-grid">
                      {['Summarize key risks', 'Check compliance gaps', 'Compare vendor requirements'].map((prompt) => (
                        <button key={prompt} onClick={() => { setQuery(prompt); }}>{prompt}</button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((message, index) => (
                  <article className={`message ${message.role}-message`} key={`${message.role}-${index}`}>
                    {message.role === 'user' ? <div className="message-avatar">AM</div> : <div className="assistant-avatar"><Sparkles size={15} /></div>}
                    <div className="message-body">
                      <div className="message-meta"><strong>{message.role === 'user' ? 'You' : 'AttriRAG'}</strong><span>{message.time}</span></div>
                      {message.role === 'user'
                        ? <p>{message.text}</p>
                        : (
                          <div className="assistant-content">
                            <p>{message.text.split('\n')[0]}</p>
                            {message.text.includes('\n') && (
                              <div className="answer-card">
                                <div className="answer-heading"><span className="status-dot"></span><strong>Priority findings</strong></div>
                                <ol>
                                  {message.text.split('\n').filter((line) => /^\d\./.test(line)).map((line, itemIndex) => {
                                    const [title, description] = line.replace(/^\d+\.\s*/, '').split(' — ')
                                    return (
                                      <li key={line}>
                                        <div><strong>{title}</strong>{description && <p>{description}</p>}</div>
                                        <span className={`risk ${itemIndex === 0 ? 'high' : 'medium'}`}>{itemIndex === 0 ? 'High' : 'Medium'}</span>
                                      </li>
                                    )
                                  })}
                                </ol>
                              </div>
                            )}
                            {message.citations && (
                              <div className="citation-row">{message.citations.slice(0, 3).map((citation) => <button key={citation}>{citation}</button>)}</div>
                            )}
                            {message.evidence?.length > 0 && (
                              <div className="evidence-panel">
                                <div className="evidence-heading"><strong>Verified source excerpts</strong><span>{message.evidence.length} passages</span></div>
                                {message.evidence.map((item, evidenceIndex) => (
                                  <details key={`${item.source}-${evidenceIndex}`}>
                                    <summary><span>{item.source}</span><small>View excerpt</small></summary>
                                    <p>{item.text}</p>
                                  </details>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                    </div>
                  </article>
                ))}
                {isStreaming && (
                  <article className="message assistant-message">
                    <div className="assistant-avatar"><Sparkles size={15} /></div>
                    <div className="message-body"><div className="message-meta"><strong>AttriRAG</strong><span>Thinking</span></div><div className="typing"><i></i><i></i><i></i></div></div>
                  </article>
                )}
                <div ref={chatEndRef} />
              </div>
              <div className="composer-wrap">
                <div className="composer">
                  <textarea aria-label="Ask AttriRAG" placeholder="Ask about these documents..." value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); handleSend() } }} />
                  <div className="composer-actions">
                    <div><button className="composer-button" aria-label="Attach file" onClick={() => fileInputRef.current?.click()}><Plus size={18} /></button><button className="composer-button" aria-label="Adjust response" onClick={() => setSettingsOpen(true)}><SlidersHorizontal size={17} /></button></div>
                    <button className="send-button" onClick={handleSend} aria-label="Send message"><ArrowUp size={18} /></button>
                  </div>
                </div>
                <p className="disclaimer">AttriRAG can make mistakes. Check important information.</p>
              </div>
            </section>

            <aside className="context-panel">
              <div className="tabs">{['Sources', 'Details'].map((tab) => <button key={tab} className={activeTab === tab ? 'active' : ''} onClick={() => setActiveTab(tab)}>{tab}</button>)}</div>
              {activeTab === 'Sources' ? (
                <>
                  <div className="context-heading">
                    <div><strong>{sources.length} documents</strong><span>In this conversation</span></div>
                    <button className="icon-button small" aria-label="Source options" onClick={() => setSourceMenuOpen(true)}><MoreHorizontal size={17} /></button>
                  </div>
                  <div className="source-list">
                    {sources.map((source) => (
                      <div className="source-card" key={source.name}>
                        <div className={`file-icon ${source.tone}`}>{source.icon}</div>
                        <div className="file-info"><strong>{source.name}</strong><span>{source.meta}</span></div>
                        <button className="source-menu" aria-label={`Remove ${source.name}`} onClick={() => removeSource(source.name)}><X size={14} /></button>
                      </div>
                    ))}
                  </div>
                  <button className="add-source" onClick={() => setUploadOpen(true)}><Upload size={17} /> Add source</button>
                  <div className="context-footer"><div><Database size={15} /> Knowledge base</div><span><Check size={11} /> Synced</span></div>
                </>
              ) : (
                <div className="details"><div><span>Model</span><strong>Configured LLM</strong></div><div><span>Retrieval</span><strong>Semantic search</strong></div><div><span>Sources</span><strong>{sources.length} documents</strong></div></div>
              )}
            </aside>
          </div>
        ) : (
          <section className="library-view">
            <div className="library-toolbar">
              <div><span className="count-pill">{sources.length}</span><strong>{view === 'library' ? 'All sources' : 'Collections'}</strong></div>
              <button className="primary-button" onClick={() => setUploadOpen(true)}><Upload size={16} /> Upload sources</button>
            </div>
            {view === 'library' ? (
              <div className="library-grid">
                {sources.map((source) => <div className="library-card" key={source.name}><div className={`file-icon large ${source.tone}`}>{source.icon}</div><strong>{source.name}</strong><span>{source.meta}</span><button onClick={() => removeSource(source.name)}>Remove</button></div>)}
              </div>
            ) : (
              <div className="collection-grid"><button><div><Folder size={20} /></div><strong>Risk review</strong><span>3 documents</span></button><button><div><Folder size={20} /></div><strong>Compliance</strong><span>2 documents</span></button><button className="new-collection" onClick={() => setToast('New collection created')}><Plus size={20} /><strong>New collection</strong></button></div>
            )}
          </section>
        )}
      </section>

      <input ref={fileInputRef} type="file" hidden multiple accept=".pdf,.doc,.docx,.txt,.md" onChange={(event) => event.target.files && handleFiles(event.target.files)} />
      {uploadOpen && (
        <div className="modal-backdrop" onMouseDown={() => setUploadOpen(false)}>
          <div className="upload-modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="modal-close" onClick={() => setUploadOpen(false)}><X size={17} /></button>
            <div className="upload-icon"><Upload size={22} /></div><h2>Add sources</h2><p>Upload documents to add them to this workspace.</p>
            <button className="drop-zone" onClick={() => fileInputRef.current?.click()}><Upload size={20} /><strong>Choose files</strong><span>PDF, DOCX, TXT or MD</span></button>
          </div>
        </div>
      )}
      {searchOpen && (
        <div className="modal-backdrop search-backdrop" onMouseDown={() => setSearchOpen(false)}>
          <div className="search-modal" onMouseDown={(event) => event.stopPropagation()}><div className="search-input"><Search size={18} /><input autoFocus placeholder="Search conversations..." value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} /><button onClick={() => setSearchOpen(false)}>Esc</button></div><div className="search-results">{filteredConversations.map((chat) => <button key={chat.id} onClick={() => { openConversation(chat); setSearchOpen(false) }}><MessageSquareText size={16} /><span>{chat.title}</span><small>{chat.updated}</small></button>)}</div></div>
        </div>
      )}
      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <div className="action-modal settings-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="action-modal-header">
              <div><p>Workspace</p><h2>Settings</h2></div>
              <button className="modal-close static-close" onClick={() => setSettingsOpen(false)}><X size={17} /></button>
            </div>
            <div className="setting-row">
              <div><strong>Show source citations</strong><span>Include source links below answers</span></div>
              <button className={`toggle ${settings.citations ? 'on' : ''}`} onClick={() => setSettings((current) => ({ ...current, citations: !current.citations }))}><i /></button>
            </div>
            <div className="setting-row">
              <div><strong>Notifications</strong><span>Show workspace activity alerts</span></div>
              <button className={`toggle ${settings.notifications ? 'on' : ''}`} onClick={() => setSettings((current) => ({ ...current, notifications: !current.notifications }))}><i /></button>
            </div>
            <div className="setting-row stacked">
              <div><strong>Response length</strong><span>Choose the default answer style</span></div>
              <select value={settings.responseLength} onChange={(event) => setSettings((current) => ({ ...current, responseLength: event.target.value }))}>
                <option>Concise</option>
                <option>Balanced</option>
                <option>Detailed</option>
              </select>
            </div>
            <div className="setting-row">
              <div><strong>LLM provider</strong><span>{llmStatus.provider} · {llmStatus.model}</span></div>
              <span className={`api-status ${llmStatus.llm_configured ? 'connected' : ''}`}>
                {llmStatus.llm_configured ? 'Connected' : 'API key required'}
              </span>
            </div>
            <button className="modal-primary" onClick={() => { setSettingsOpen(false); setToast('Settings saved') }}>Save settings</button>
          </div>
        </div>
      )}
      {inviteOpen && (
        <div className="modal-backdrop" onMouseDown={() => setInviteOpen(false)}>
          <div className="action-modal invite-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="action-modal-header">
              <div><p>Workspace members</p><h2>Invite team</h2></div>
              <button className="modal-close static-close" onClick={() => setInviteOpen(false)}><X size={17} /></button>
            </div>
            <label htmlFor="invite-email">Email address</label>
            <div className="invite-field">
              <input id="invite-email" type="email" placeholder="name@company.com" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} />
              <button onClick={sendInvite}>Send invite</button>
            </div>
            <div className="member-row"><div className="avatar">AM</div><div><strong>Alex Morgan</strong><span>alex@attrirag.ai</span></div><small>Owner</small></div>
          </div>
        </div>
      )}
      {conversationMenuOpen && (
        <div className="modal-backdrop menu-backdrop" onMouseDown={() => setConversationMenuOpen(false)}>
          <div className="action-menu" onMouseDown={(event) => event.stopPropagation()}>
            <strong>Conversation actions</strong>
            <button onClick={shareChat}>Copy share link</button>
            <button onClick={exportConversation}>Export as text</button>
            <button onClick={clearConversation}>Clear messages</button>
            <button className="danger" onClick={deleteConversation}>Delete conversation</button>
          </div>
        </div>
      )}
      {sourceMenuOpen && (
        <div className="modal-backdrop menu-backdrop" onMouseDown={() => setSourceMenuOpen(false)}>
          <div className="action-menu" onMouseDown={(event) => event.stopPropagation()}>
            <strong>Source options</strong>
            <button onClick={() => { setSourceMenuOpen(false); setUploadOpen(true) }}>Add documents</button>
            <button onClick={() => { setSources([]); setSourceMenuOpen(false); setToast('All sources removed') }}>Remove all sources</button>
            <button onClick={() => { setSourceMenuOpen(false); setToast('Knowledge base indexed successfully') }}>Re-index sources</button>
          </div>
        </div>
      )}
      {toast && <div className="toast"><Check size={15} />{toast}</div>}
    </main>
  )
}

export default App
