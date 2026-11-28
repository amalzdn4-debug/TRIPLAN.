# Generates public/globe/earth-lights.jpg ("Earth at night" in TriPlan colours) from GeoNames city
# locations (the "cities.json" npm package, GeoNames data, CC BY 4.0).
# Usage: python3 scripts/globe-texture.py path/to/cities.json
import json, numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
W,H=4096,2048
d=json.load(open(__import__('sys').argv[1]))
lat=np.array([float(c['lat']) for c in d]); lng=np.array([float(c['lng']) for c in d])
x=((lng+180)/360*W).astype(int)%W; y=((90-lat)/180*H).astype(int).clip(0,H-1)
hist=np.zeros((H,W),np.float32); np.add.at(hist,(y,x),1)
def wrapblur(a,s):
    pad=int(4*s)+1; a2=np.concatenate([a[:,-pad:],a,a[:,:pad]],1); b=gaussian_filter(a2,s); return b[:,pad:-pad]
land=wrapblur((hist>0).astype(np.float32),14); land=np.clip((land-0.004)/0.05,0,1)**0.6
lights_core=wrapblur(hist,0.7); lights_glow=wrapblur(hist,3.0)
lc=np.clip(np.log1p(lights_core*3)/3.2,0,1); lg=np.clip(np.log1p(lights_glow*6)/4.5,0,1)
navy=np.array([12,32,57])/255; navy_deep=np.array([7,19,35])/255
ys=np.linspace(-1,1,H)[:,None]
ocean=navy_deep*(1-0.35*(1-ys**2))[...,None]*0+navy_deep+ (navy-navy_deep)*(1-np.abs(ys))[...,None]*0.6
img=np.broadcast_to(ocean,(H,W,3)).copy()
landcol=np.array([64,62,58])/255  # muted dark land
img=img*(1-land[...,None]*0.85)+landcol*land[...,None]*0.85
champ=np.array([198,166,105])/255; warm=np.array([255,226,170])/255
img=img+champ*lg[...,None]*0.55+warm*lc[...,None]*0.9
img=np.clip(img,0,1)
Image.fromarray((img*255).astype(np.uint8)).save('public/globe/earth-lights.jpg',quality=86,optimize=True,progressive=True)

print("ok")
