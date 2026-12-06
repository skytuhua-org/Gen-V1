import hashlib,os,sys
root=sys.argv[1]; rows=[]
for d,dirs,files in os.walk(root):
  for n in sorted(dirs+files):
    p=os.path.join(d,n); r=os.path.relpath(p,root)
    if os.path.islink(p): rows.append(f"l {r} -> {os.readlink(p)}")
    elif os.path.isfile(p): rows.append(f"f {r} {hashlib.sha256(open(p,'rb').read()).hexdigest()}")
    elif os.path.isdir(p): rows.append(f"d {r}")
    else: sys.exit(f"unsupported node {r}")
sys.stdout.write("\n".join(sorted(rows))+"\n")
