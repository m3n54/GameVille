'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { Socket } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@/types';

interface ChatBoxProps {
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  myNickname: string;
  myId: string | null;
  roomPin?: string;
}

interface ChatMessage {
  id: string;
  playerId: string;
  nickname: string;
  text: string;
  timestamp: number;
}

const MAX_MESSAGES = 100;
const MAX_STORED_ROOMS = 20;
const chatHistoryByPin = new Map<string, ChatMessage[]>();

function getStoredMessages(roomPin?: string): ChatMessage[] {
  if (!roomPin) return [];
  return chatHistoryByPin.get(roomPin) ?? [];
}

function setStoredMessages(roomPin: string | undefined, next: ChatMessage[]): void {
  if (!roomPin) return;
  if (chatHistoryByPin.has(roomPin)) {
    chatHistoryByPin.delete(roomPin);
  }
  chatHistoryByPin.set(roomPin, next);
  while (chatHistoryByPin.size > MAX_STORED_ROOMS) {
    const oldestKey = chatHistoryByPin.keys().next().value;
    if (oldestKey === undefined) break;
    chatHistoryByPin.delete(oldestKey);
  }
}

export default function ChatBox({ socket, myNickname, myId, roomPin }: ChatBoxProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => getStoredMessages(roomPin));
  const [input, setInput] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const prevRoomPinRef = useRef(roomPin);

  useEffect(() => {
    if (prevRoomPinRef.current !== roomPin) {
      prevRoomPinRef.current = roomPin;
      setMessages(getStoredMessages(roomPin));
    }
  }, [roomPin]);

  const appendMessage = useCallback(
    (msg: ChatMessage) => {
      setMessages((prev) => {
        const next = [...prev, msg];
        const trimmed = next.length > MAX_MESSAGES ? next.slice(next.length - MAX_MESSAGES) : next;
        setStoredMessages(roomPin, trimmed);
        return trimmed;
      });
    },
    [roomPin],
  );

  useEffect(() => {
    if (!socket) return;
    const handler = (data: { playerId: string; nickname: string; text: string }) => {
      appendMessage({
        ...data,
        id: `${Date.now()}-${Math.random()}`,
        timestamp: Date.now(),
      });
    };
    socket.on('chat:received', handler);
    return () => {
      socket.off('chat:received', handler);
    };
  }, [socket, appendMessage]);

  useEffect(() => {
    if (messages.length === 0) return;
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages]);

  const send = () => {
    const trimmed = input.trim();
    if (!trimmed || !socket) return;
    socket.emit('chat:message', { text: trimmed });
    appendMessage({
      id: `me-${Date.now()}-${Math.random()}`,
      playerId: myId ?? socket.id ?? '',
      nickname: myNickname,
      text: trimmed,
      timestamp: Date.now(),
    });
    setInput('');
  };

  return (
    <div className="flex flex-col h-64 bg-white rounded-cute shadow-soft">
      <div ref={listRef} className="flex-1 overflow-y-auto p-3 space-y-2">
        {messages.map((msg) => {
          // FE-1: compare against the stable myId, not socket.id.
          const isSelf = msg.playerId !== '' && msg.playerId === myId;
          return (
            <div key={msg.id} className={`flex ${isSelf ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] px-3 py-2 rounded-xl text-sm ${
                isSelf
                  ? 'bg-primary text-white rounded-br-md'
                  : 'bg-gray-100 text-cute-text rounded-bl-md'
              }`}>
                {!isSelf && (
                  <p className="text-xs font-bold text-cute-muted mb-1">{msg.nickname}</p>
                )}
                {msg.text}
              </div>
            </div>
          );
        })}
      </div>
      <div className="p-2 border-t border-gray-100 flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          placeholder="Ketik pesan..."
          aria-label="Ketik pesan chat"
          maxLength={100}
          className="flex-1 min-w-0 px-3 py-2 bg-gray-50 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-pink-200"
        />
        <button
          type="button"
          onClick={send}
          disabled={!input.trim()}
          className="shrink-0 min-h-[44px] px-3 py-2 bg-pink-500 text-white rounded-xl text-sm font-bold disabled:bg-pink-200 disabled:text-gray-800 disabled:cursor-not-allowed"
        >
          Kirim
        </button>
      </div>
    </div>
  );
}
