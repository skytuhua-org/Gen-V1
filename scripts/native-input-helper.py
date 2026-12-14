import ctypes,sys,time
u=ctypes.windll.user32
try: u.SetProcessDPIAware()
except Exception: pass
INPUT_MOUSE=0;INPUT_KEYBOARD=1
KEYEVENTF_KEYUP=0x0002
KEYEVENTF_UNICODE=0x0004
MOUSEEVENTF_LEFTDOWN=0x0002;MOUSEEVENTF_LEFTUP=0x0004
class KEYBDINPUT(ctypes.Structure):
    _fields_=[('wVk',ctypes.c_ushort),('wScan',ctypes.c_ushort),('dwFlags',ctypes.c_ulong),('time',ctypes.c_ulong),('dwExtraInfo',ctypes.POINTER(ctypes.c_ulong))]
class MOUSEINPUT(ctypes.Structure):
    _fields_=[('dx',ctypes.c_long),('dy',ctypes.c_long),('mouseData',ctypes.c_ulong),('dwFlags',ctypes.c_ulong),('time',ctypes.c_ulong),('dwExtraInfo',ctypes.POINTER(ctypes.c_ulong))]
class INPUT_union(ctypes.Union):
    _fields_=[('ki',KEYBDINPUT),('mi',MOUSEINPUT)]
class INPUT(ctypes.Structure):
    _fields_=[('type',ctypes.c_ulong),('u',INPUT_union)]
EXTENDED={0x25,0x26,0x27,0x28,0x24,0x23}
def send_key(vk):
    ext=1 if vk in EXTENDED else 0
    inp=INPUT();inp.type=INPUT_KEYBOARD
    inp.u.ki=KEYBDINPUT(vk,0,ext,0,None)
    u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
    inp2=INPUT();inp2.type=INPUT_KEYBOARD
    inp2.u.ki=KEYBDINPUT(vk,0,KEYEVENTF_KEYUP|ext,0,None)
    u.SendInput(1,ctypes.byref(inp2),ctypes.sizeof(INPUT))
def click(x,y):
    u.SetCursorPos(x,y)
    time.sleep(0.05)
    inp=INPUT();inp.type=INPUT_MOUSE
    inp.u.mi=MOUSEINPUT(0,0,0,MOUSEEVENTF_LEFTDOWN,0,None)
    u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
    time.sleep(0.05)
    inp2=INPUT();inp2.type=INPUT_MOUSE
    inp2.u.mi=MOUSEINPUT(0,0,0,MOUSEEVENTF_LEFTUP,0,None)
    u.SendInput(1,ctypes.byref(inp2),ctypes.sizeof(INPUT))

def findrect(substr):
    import ctypes.wintypes as wt
    hits=[]
    WNDENUMPROC=ctypes.WINFUNCTYPE(ctypes.c_bool,wt.HWND,wt.LPARAM)
    def cb(hwnd,lp):
        if not u.IsWindowVisible(hwnd):return True
        ln=u.GetWindowTextLengthW(hwnd)
        if ln==0:return True
        buf=ctypes.create_unicode_buffer(ln+1)
        u.GetWindowTextW(hwnd,buf,ln+1)
        if substr.lower() in buf.value.lower():
            r=wt.RECT()
            u.GetWindowRect(hwnd,ctypes.byref(r))
            hits.append((hwnd,r.left,r.top,r.right,r.bottom,buf.value))
        return True
    u.EnumWindows(WNDENUMPROC(cb),0)
    return hits

VK={'insert':0x2D,'tab':0x09,'escape':0x1B,'space':0x20,'enter':0x0D,'left':0x25,'up':0x26,'right':0x27,'down':0x28,'home':0x24,'end':0x23,'backspace':0x08,'delete':0x2E,'pageup':0x21,'pagedown':0x22,'ctrl':0x11,'equal':0xBB,'minus':0xBD,'zero':0x30}
for line in sys.stdin:
    parts=line.split()
    if not parts: continue
    cmd=parts[0]
    if cmd=='move':
        u.SetCursorPos(int(parts[1]),int(parts[2]))
        sys.stdout.write('ok\n');sys.stdout.flush()
    elif cmd=='click':
        click(int(parts[1]),int(parts[2]))
        sys.stdout.write('ok\n');sys.stdout.flush()
    elif cmd=='combo':
        # combo <modvk-name> <key-name>: hold the modifier, tap the key, release
        mod=VK[parts[1]];key=VK[parts[2]]
        ext=1 if mod in EXTENDED else 0
        si=INPUT();si.type=INPUT_KEYBOARD
        si.u.ki=KEYBDINPUT(mod,0,ext,0,None)
        u.SendInput(1,ctypes.byref(si),ctypes.sizeof(INPUT))
        time.sleep(0.08)
        send_key(key)
        time.sleep(0.08)
        si2=INPUT();si2.type=INPUT_KEYBOARD
        si2.u.ki=KEYBDINPUT(mod,0,KEYEVENTF_KEYUP|ext,0,None)
        u.SendInput(1,ctypes.byref(si2),ctypes.sizeof(INPUT))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
    elif cmd=='raise':
        hits=findrect(' '.join(parts[1:]))
        if hits:
            hwnd=hits[0][0]
            import ctypes.wintypes as wt
            SWP_NOSIZE=0x1;SWP_NOMOVE=0x2;HWND_TOPMOST=-1;HWND_NOTOPMOST=-2
            u.SetWindowPos(hwnd,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE)
            u.SetWindowPos(hwnd,HWND_NOTOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE)
            SW_RESTORE=9
            u.ShowWindow(hwnd,SW_RESTORE)
            u.SetForegroundWindow(hwnd)
            sys.stdout.write('raised'+chr(10))
        else:
            sys.stdout.write('none'+chr(10))
        sys.stdout.flush()
    elif cmd=='findrect':
        hits=findrect(' '.join(parts[1:]))
        if hits:
            h=hits[0]
            sys.stdout.write(str(h[1])+' '+str(h[2])+' '+str(h[3])+' '+str(h[4])+chr(10))
        else:
            sys.stdout.write('none'+chr(10))
        sys.stdout.flush()
    elif cmd=='key':
        send_key(VK[parts[1]])
        sys.stdout.write('ok\n');sys.stdout.flush()
    elif cmd=='type':
        text=line[5:].rstrip(chr(13)+chr(10))
        for ch in text:
            scan=u.VkKeyScanW(ord(ch))&0xFFFF
            vk=scan&0xFF
            shift=(scan>>8)&1
            if vk!=0xFF and vk!=0:
                if shift:
                    si=INPUT();si.type=INPUT_KEYBOARD
                    si.u.ki=KEYBDINPUT(0x10,0,0,0,None)
                    u.SendInput(1,ctypes.byref(si),ctypes.sizeof(INPUT))
                inp=INPUT();inp.type=INPUT_KEYBOARD
                inp.u.ki=KEYBDINPUT(vk,0,0,0,None)
                u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
                inp2=INPUT();inp2.type=INPUT_KEYBOARD
                inp2.u.ki=KEYBDINPUT(vk,0,KEYEVENTF_KEYUP,0,None)
                u.SendInput(1,ctypes.byref(inp2),ctypes.sizeof(INPUT))
                if shift:
                    si2=INPUT();si2.type=INPUT_KEYBOARD
                    si2.u.ki=KEYBDINPUT(0x10,0,KEYEVENTF_KEYUP,0,None)
                    u.SendInput(1,ctypes.byref(si2),ctypes.sizeof(INPUT))
            else:
                inp=INPUT();inp.type=INPUT_KEYBOARD
                inp.u.ki=KEYBDINPUT(0,ord(ch),KEYEVENTF_UNICODE,0,None)
                u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
                inp2=INPUT();inp2.type=INPUT_KEYBOARD
                inp2.u.ki=KEYBDINPUT(0,ord(ch),KEYEVENTF_UNICODE|KEYEVENTF_KEYUP,0,None)
                u.SendInput(1,ctypes.byref(inp2),ctypes.sizeof(INPUT))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
    elif cmd=='wheel':
        u.SetCursorPos(int(parts[1]),int(parts[2]))
        time.sleep(0.05)
        inp=INPUT();inp.type=INPUT_MOUSE
        inp.u.mi=MOUSEINPUT(0,0,ctypes.c_ulong(int(parts[3])).value,0x0800,0,None)
        u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
    elif cmd=='pos':
        class P(ctypes.Structure):
            _fields_=[('x',ctypes.c_long),('y',ctypes.c_long)]
        p=P();u.GetCursorPos(ctypes.byref(p))
        sys.stdout.write('%d %d\n'%(p.x,p.y));sys.stdout.flush()
    elif cmd=='down':
        u.SetCursorPos(int(parts[1]),int(parts[2]))
        time.sleep(0.05)
        inp=INPUT();inp.type=INPUT_MOUSE
        inp.u.mi=MOUSEINPUT(0,0,0,MOUSEEVENTF_LEFTDOWN,0,None)
        u.SendInput(1,ctypes.byref(inp),ctypes.sizeof(INPUT))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
    elif cmd=='dragstep':
        u.SetCursorPos(int(parts[1]),int(parts[2]))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
    elif cmd=='up':
        inp2=INPUT();inp2.type=INPUT_MOUSE
        inp2.u.mi=MOUSEINPUT(0,0,0,MOUSEEVENTF_LEFTUP,0,None)
        u.SendInput(1,ctypes.byref(inp2),ctypes.sizeof(INPUT))
        sys.stdout.write('ok'+chr(10));sys.stdout.flush()
