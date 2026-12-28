"use client";

import React, { useState, useRef, useEffect, Suspense } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  OrbitControls,
  Float,
  RoundedBox,
  Html,
  useTexture,
  Environment,
  ContactShadows,
} from "@react-three/drei";
import * as THREE from "three";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getFirestore,
  doc as firestoreDoc,
  onSnapshot,
  setDoc,
} from "firebase/firestore";
import {
  Sparkles,
  X,
  Plus,
  FileText,
  Trash2,
  Store,
  Image as ImageIcon,
  Settings,
  Lock,
  Upload,
  Check,
  MessageCircle,
} from "lucide-react";

const firebaseConfig = {
  apiKey: "AIzaSyBDqjzx6qGWOC6793RnK9XGggCQIbLu36U",
  authDomain: "norah-boutique-9f76f.firebaseapp.com",
  projectId: "norah-boutique-9f76f",
  storageBucket: "norah-boutique-9f76f.firebasestorage.app",
  messagingSenderId: "718067810733",
  appId: "1:718067810733:web:64dc7921a6c36fd16d2124",
};

// Firestore document that holds the live dress list: boutique/simulator3d
function getBoutiqueDocRef() {
  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  return firestoreDoc(getFirestore(app), "boutique", "simulator3d");
}

const LOCAL_CACHE_KEY = "norah_boutique_items_v2";
// Firestore documents are capped at 1 MiB; keep a safety margin
const MAX_DOC_BYTES = 950_000;

// Per-photo budget (characters of the data URL) so several dresses fit in one document
const PHOTO_MAX_CHARS = 350_000;
// Largest side first; the cleaner steps down only if a photo is too big to sync
const PHOTO_SIZES = [1400, 1200, 1000, 800];

// Garment geometry: the top edge of each dress sits just under the gold hanger bar
const HANGER_BAR_Y = 1.98;
const HANGER_BAR_RADIUS = 0.018;
const GARMENT_TOP_Y = HANGER_BAR_Y - HANGER_BAR_RADIUS; // 1.962, touching the bar's underside
const PHOTO_HEIGHT = 1.95;
const PLACEHOLDER_HEIGHT = 1.75;

// Pure-white threshold: only true background is removed, so pastel and cream fabrics keep their color
const WHITE_THRESHOLD = 246;
// Narrow soft edge: pixels between SOFT_EDGE_START and the threshold fade out
const SOFT_EDGE_START = 238;

interface StoreItem {
  id: number;
  sku: string;
  name: string;
  price: number;
  stock: number;
  color: string;
  image?: string;
}

const DEFAULT_ITEMS: StoreItem[] = [
  {
    id: 1,
    sku: "NWC-101",
    name: "Western Maxi Dress",
    price: 2899,
    stock: 8,
    color: "#d97706",
    image: "",
  },
  {
    id: 2,
    sku: "NWC-102",
    name: "Denim Crop Jacket",
    price: 2499,
    stock: 4,
    color: "#2563eb",
    image: "",
  },
  {
    id: 3,
    sku: "NWC-103",
    name: "Party Wear Gown",
    price: 3299,
    stock: 5,
    color: "#059669",
    image: "",
  },
];

const ADMIN_PIN = "884825";

function writeLocalCache(items: StoreItem[]) {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(items));
  } catch (e) {
    console.warn("Local cache write failed", e);
  }
}

/* ------------------------------------------------------------------
   Photo cleaning: edge-connected flood fill of pure-white background
   ------------------------------------------------------------------ */

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image"));
    };
    img.src = url;
  });
}

/**
 * Makes pure-white background pixels transparent.
 * - Only pixels with R, G, B above WHITE_THRESHOLD that are connected to the
 *   image border are removed, so pastel fabrics and white patterns inside the
 *   dress are preserved.
 * - Pixels touching the removed background get a narrow soft edge and are
 *   de-whitened, so the cut is smooth with no white halo.
 */
function removeWhiteBackground(imageData: ImageData) {
  const { data, width: w, height: h } = imageData;
  const total = w * h;

  const isCandidate = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a === 0 || (r > WHITE_THRESHOLD && g > WHITE_THRESHOLD && b > WHITE_THRESHOLD)) {
      isCandidate[p] = 1;
    }
  }

  // Flood fill from every border pixel through connected candidates
  const removed = new Uint8Array(total);
  const stack = new Int32Array(total);
  let sp = 0;
  const push = (p: number) => {
    if (isCandidate[p] && !removed[p]) {
      removed[p] = 1;
      stack[sp++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }

  while (sp > 0) {
    const p = stack[--sp];
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (y > 0) push(p - w);
    if (y < h - 1) push(p + w);
  }

  // Make the removed background fully transparent
  for (let p = 0; p < total; p++) {
    if (removed[p]) data[p * 4 + 3] = 0;
  }

  // Narrow soft edge on light pixels that touch the removed background
  for (let p = 0; p < total; p++) {
    if (removed[p]) continue;

    const x = p % w;
    const y = (p - x) / w;
    const touchesBackground =
      (x > 0 && removed[p - 1]) ||
      (x < w - 1 && removed[p + 1]) ||
      (y > 0 && removed[p - w]) ||
      (y < h - 1 && removed[p + w]);
    if (!touchesBackground) continue;

    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const whiteness = Math.min(r, g, b);
    if (whiteness <= SOFT_EDGE_START) continue;

    const t = Math.min(1, Math.max(0, (whiteness - SOFT_EDGE_START) / (WHITE_THRESHOLD - SOFT_EDGE_START)));
    const alpha = 1 - t;
    if (alpha <= 0.02) {
      data[i + 3] = 0;
      continue;
    }

    // Remove the white that bleeds through semi-transparent edge pixels
    const unmix = (c: number) =>
      Math.min(255, Math.max(0, (c - 255 * (1 - alpha)) / alpha));
    data[i] = unmix(r);
    data[i + 1] = unmix(g);
    data[i + 2] = unmix(b);
    data[i + 3] = Math.round(alpha * 255);
  }
}

/**
 * Cleans a dress photo and encodes it for Firestore.
 * Keeps the largest resolution whose encoding fits the per-photo budget:
 * lossless PNG with alpha first, then WebP with alpha, stepping down in size.
 * Returns null if nothing fits.
 */
async function processDressPhoto(file: File): Promise<string | null> {
  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  if (!srcW || !srcH) throw new Error("Empty image");
  const srcMax = Math.max(srcW, srcH);

  let previousSide = -1;
  for (const maxSide of PHOTO_SIZES) {
    // Skip sizes that would not change the image
    if (previousSide !== -1 && srcMax <= maxSide) continue;
    previousSide = maxSide;

    const scale = Math.min(1, maxSide / srcMax);
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas not supported");

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const imageData = ctx.getImageData(0, 0, w, h);
    removeWhiteBackground(imageData);
    ctx.putImageData(imageData, 0, 0);

    const png = canvas.toDataURL("image/png");
    if (png.length <= PHOTO_MAX_CHARS) return png;

    const webp = canvas.toDataURL("image/webp", 0.92);
    if (webp.startsWith("data:image/webp") && webp.length <= PHOTO_MAX_CHARS) {
      return webp;
    }
  }

  return null;
}

function TexturedDressPlane({
  imageUrl,
  isSelected,
  onSelect,
  onHover,
}: {
  imageUrl: string;
  isSelected: boolean;
  onSelect: () => void;
  onHover: (state: boolean) => void;
}) {
  const texture = useTexture(imageUrl);
  const { gl } = useThree();
  const [dimensions, setDimensions] = useState<[number, number]>([1.35, PHOTO_HEIGHT]);

  useEffect(() => {
    if (!texture) return;

    // Ultra-sharp sampling: max anisotropy, mipmapped minification, linear magnification
    const maxAniso = gl.capabilities.getMaxAnisotropy();
    texture.anisotropy = Math.min(16, maxAniso);
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    // Photos are sRGB, so decoding them this way keeps their original colors
    texture.colorSpace = THREE.SRGBColorSpace;

    if (texture.image) {
      const img = texture.image as HTMLImageElement;
      if (img.width && img.height) {
        // Keep the photo's true proportions at a fixed height that hangs from the hanger
        const aspect = img.width / img.height;
        const calculatedWidth = Math.min(Math.max(PHOTO_HEIGHT * aspect, 0.85), 1.85);
        setDimensions([calculatedWidth, PHOTO_HEIGHT]);
      }
    }
    texture.needsUpdate = true;
  }, [texture, gl]);

  return (
    <mesh
      scale={isSelected ? 1.06 : 1}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(true);
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        onHover(false);
        document.body.style.cursor = "auto";
      }}
    >
      <planeGeometry args={dimensions} />
      {/* Unlit basic material: the photo keeps its exact, vivid colors instead of
          being re-lit by the studio lights, which is what washed fabrics out */}
      <meshBasicMaterial
        map={texture}
        color="#ffffff"
        transparent={true}
        alphaTest={0.05}
        toneMapped={false}
        side={THREE.DoubleSide}
        depthWrite={true}
      />
    </mesh>
  );
}

function PlaceholderGarment({
  color,
  isSelected,
  onSelect,
  onHover,
}: {
  color: string;
  isSelected: boolean;
  onSelect: () => void;
  onHover: (state: boolean) => void;
}) {
  return (
    <RoundedBox
      args={[1.15, PLACEHOLDER_HEIGHT, 0.14]}
      radius={0.06}
      smoothness={4}
      scale={isSelected ? 1.06 : 1}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(true);
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        onHover(false);
        document.body.style.cursor = "auto";
      }}
    >
      <meshStandardMaterial color={color} roughness={0.35} metalness={0.1} />
    </RoundedBox>
  );
}

function DressDisplay({
  item,
  position,
  isSelected,
  onSelect,
}: {
  item: StoreItem;
  position: [number, number, number];
  isSelected: boolean;
  onSelect: (item: StoreItem) => void;
}) {
  const meshRef = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState(false);

  const hasPhoto = !!item.image && item.image.trim() !== "";
  const garmentHeight = hasPhoto ? PHOTO_HEIGHT : PLACEHOLDER_HEIGHT;
  // Center the garment so its top edge sits exactly under the gold hanger bar
  const garmentCenterY = GARMENT_TOP_Y - garmentHeight / 2;

  useFrame((state) => {
    if (meshRef.current) {
      const targetRot = isSelected
        ? Math.sin(state.clock.elapsedTime * 1.2) * 0.25
        : Math.sin(state.clock.elapsedTime * 0.7 + item.id) * 0.14;
      meshRef.current.rotation.y = THREE.MathUtils.lerp(
        meshRef.current.rotation.y,
        targetRot,
        0.08
      );
    }
  });

  return (
    <group position={position}>
      <mesh position={[0, 2.25, 0]}>
        <cylinderGeometry args={[0.022, 0.022, 0.55, 20]} />
        <meshStandardMaterial color="#c5a059" metalness={0.85} roughness={0.2} />
      </mesh>
      <mesh position={[0, HANGER_BAR_Y, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[HANGER_BAR_RADIUS, HANGER_BAR_RADIUS, 0.65, 20]} />
        <meshStandardMaterial color="#c5a059" metalness={0.85} roughness={0.2} />
      </mesh>

      <Float speed={1.6} rotationIntensity={0.04} floatIntensity={0.12}>
        <group ref={meshRef} position={[0, garmentCenterY, 0]}>
          {hasPhoto ? (
            <Suspense
              fallback={
                <PlaceholderGarment
                  color={item.color}
                  isSelected={isSelected}
                  onSelect={() => onSelect(item)}
                  onHover={setHovered}
                />
              }
            >
              <TexturedDressPlane
                imageUrl={item.image as string}
                isSelected={isSelected}
                onSelect={() => onSelect(item)}
                onHover={setHovered}
              />
            </Suspense>
          ) : (
            <PlaceholderGarment
              color={item.color}
              isSelected={isSelected}
              onSelect={() => onSelect(item)}
              onHover={setHovered}
            />
          )}
        </group>
      </Float>

      <mesh position={[0, -0.32, 0]} receiveShadow>
        <cylinderGeometry args={[0.68, 0.76, 0.14, 36]} />
        <meshStandardMaterial color="#f3f4f6" roughness={0.25} metalness={0.05} />
      </mesh>
      <mesh position={[0, -0.24, 0]}>
        <cylinderGeometry args={[0.69, 0.69, 0.025, 36]} />
        <meshStandardMaterial color="#c5a059" metalness={0.85} roughness={0.2} />
      </mesh>

      {/* Price badge sits below the hem so it never covers the dress design */}
      <Html position={[0, -0.2, 0.55]} center distanceFactor={8}>
        <div
          onClick={() => onSelect(item)}
          className={`cursor-pointer select-none px-3.5 py-2 rounded-xl border transition-all duration-200 whitespace-nowrap shadow-md backdrop-blur-md ${
            isSelected || hovered
              ? "bg-neutral-900 text-white border-amber-400 scale-105"
              : "bg-white/95 text-neutral-900 border-neutral-200/80 hover:border-amber-400"
          }`}
        >
          <p className="text-xs font-semibold tracking-tight">{item.name}</p>
          <p
            className={`text-[11px] font-medium mt-0.5 ${
              isSelected || hovered ? "text-amber-300" : "text-amber-700"
            }`}
          >
            ₹{item.price} • {item.stock} Left
          </p>
        </div>
      </Html>
    </group>
  );
}

export default function NorahBoutique3D() {
  const [items, setItems] = useState<StoreItem[]>(DEFAULT_ITEMS);
  const [selectedItem, setSelectedItem] = useState<StoreItem | null>(null);
  const [showAdmin, setShowAdmin] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState(false);
  const [processing, setProcessing] = useState(false);

  const [newName, setNewName] = useState("");
  const [newSku, setNewSku] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newStock, setNewStock] = useState("");
  const [newImage, setNewImage] = useState("");

  // Always holds the latest list, so async handlers never work from a stale copy
  const itemsRef = useRef<StoreItem[]>(DEFAULT_ITEMS);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // Real-time sync: localStorage gives an instant first paint,
  // then Firestore's onSnapshot keeps every device in sync.
  useEffect(() => {
    let fallback: StoreItem[] = DEFAULT_ITEMS;
    try {
      const saved = localStorage.getItem(LOCAL_CACHE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          fallback = parsed;
        }
      }
    } catch (e) {
      console.error("Failed to load local fallback", e);
    }
    setItems(fallback);

    const ref = getBoutiqueDocRef();
    const unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          const remote = snap.data()?.items;
          if (Array.isArray(remote)) {
            setItems(remote as StoreItem[]);
            writeLocalCache(remote as StoreItem[]);
          }
        } else if (!snap.metadata.fromCache) {
          // Only seed the cloud document after confirming it truly doesn't exist
          setDoc(ref, { items: fallback }).catch((e) =>
            console.error("Failed to seed Firestore document", e)
          );
        }
      },
      (error) => {
        console.error("Firestore sync error", error);
      }
    );

    return () => unsubscribe();
  }, []);

  const saveItems = async (updated: StoreItem[]): Promise<boolean> => {
    const bytes = new TextEncoder().encode(JSON.stringify(updated)).length;
    if (bytes > MAX_DOC_BYTES) {
      alert(
        "Photos are too large to sync. Please use smaller images or remove a photo. (ദയവായി ചെറിയ സൈസുള്ള ഫോട്ടോകൾ ഉപയോഗിക്കുക.)"
      );
      return false;
    }

    itemsRef.current = updated;
    setItems(updated);
    writeLocalCache(updated);
    try {
      await setDoc(getBoutiqueDocRef(), { items: updated });
      return true;
    } catch (e) {
      console.error("Failed to sync dresses to Firestore", e);
      alert("Could not sync changes to the cloud. Please check your connection and try again.");
      return false;
    }
  };

  const handleImageUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    itemId?: number
  ) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    setProcessing(true);
    try {
      const cleaned = await processDressPhoto(file);
      if (!cleaned) {
        alert(
          "This photo is too detailed to sync even after compression. Please upload a smaller image."
        );
        return;
      }

      if (itemId !== undefined) {
        const updated = itemsRef.current.map((item) =>
          item.id === itemId ? { ...item, image: cleaned } : item
        );
        await saveItems(updated);
        setSelectedItem((prev) =>
          prev && prev.id === itemId ? { ...prev, image: cleaned } : prev
        );
      } else {
        setNewImage(cleaned);
      }
    } catch (err) {
      console.error("Photo processing failed", err);
      alert("Could not process this photo. Please try a different image.");
    } finally {
      setProcessing(false);
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName || !newPrice) return;
    const current = itemsRef.current;
    const nextItem: StoreItem = {
      id: Date.now(),
      sku: newSku || `NWC-${100 + current.length + 1}`,
      name: newName,
      price: Number(newPrice),
      stock: Number(newStock) || 5,
      color: "#d97706",
      image: newImage,
    };
    const ok = await saveItems([...current, nextItem]);
    if (!ok) return;
    setNewName("");
    setNewSku("");
    setNewPrice("");
    setNewStock("");
    setNewImage("");
  };

  const handleDeleteItem = (id: number) => {
    const updated = itemsRef.current.filter((item) => item.id !== id);
    saveItems(updated);
    if (selectedItem?.id === id) setSelectedItem(null);
  };

  const handlePinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput === ADMIN_PIN) {
      setIsUnlocked(true);
      setPinError(false);
    } else {
      setPinError(true);
    }
  };

  const exportPDF = () => {
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("NORAH WESTERN COLLECTION - STOCK REPORT", 14, 20);
    doc.setFontSize(10);
    doc.text(`Generated on: ${new Date().toLocaleDateString()}`, 14, 28);

    autoTable(doc, {
      startY: 35,
      head: [["SKU", "Dress Name", "Price (INR)", "Stock Available"]],
      body: items.map((i) => [i.sku, i.name, `Rs. ${i.price}`, `${i.stock} pcs`]),
    });

    doc.save("Norah_Western_Collection_Stock.pdf");
  };

  const handleWhatsAppOrder = (item: StoreItem) => {
    const message = encodeURIComponent(
      `Hello Norah Western Collection! I would like to order:\n*${item.name}* (${item.sku})\nPrice: ₹${item.price}`
    );
    window.open(`https://wa.me/?text=${message}`, "_blank");
  };

  const spacing = 2.6;
  const startX = -((items.length - 1) * spacing) / 2;
  return (
    <div className="relative w-full h-screen bg-[#faf9f6] text-neutral-900 overflow-hidden font-sans">
      <header className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-4 sm:px-8 py-4 bg-white/80 backdrop-blur-md border-b border-neutral-200/70">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-sm sm:text-base font-bold tracking-[0.18em] text-neutral-900 uppercase">
              NORAH WESTERN COLLECTION
            </h1>
            <p className="text-[11px] text-neutral-500 hidden sm:block">
              Luxury 3D Virtual Boutique
            </p>
          </div>
        </div>

        <button
          onClick={() => setShowAdmin(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-full bg-neutral-900 hover:bg-neutral-800 text-white text-xs sm:text-sm font-medium shadow-sm transition cursor-pointer"
        >
          <Settings className="w-4 h-4 text-amber-400" />
          <span>Manage Stock & PDF</span>
        </button>
      </header>

      <div className="absolute top-24 left-0 right-0 z-10 text-center pointer-events-none">
        <p className="text-xs sm:text-sm font-semibold tracking-[0.35em] text-amber-700/80 uppercase">
          NORAH WESTERN COLLECTION
        </p>
      </div>

      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [0, 1.35, 6.2], fov: 42 }}
        onPointerMissed={() => setSelectedItem(null)}
      >
        <color attach="background" args={["#faf9f6"]} />
        <fog attach="fog" args={["#faf9f6", 10, 22]} />

        <ambientLight intensity={1.1} />
        <directionalLight position={[4, 8, 6]} intensity={1.3} castShadow />
        <directionalLight position={[-4, 5, -4]} intensity={0.5} />
        <Environment preset="studio" />

        <group position={[0, -0.35, 0]}>
          {items.map((item, idx) => (
            <DressDisplay
              key={item.id}
              item={item}
              position={[startX + idx * spacing, 0, 0]}
              isSelected={selectedItem?.id === item.id}
              onSelect={(clicked) => setSelectedItem(clicked)}
            />
          ))}

          <ContactShadows
            position={[0, -0.39, 0]}
            opacity={0.35}
            scale={18}
            blur={2.4}
            far={4}
          />
        </group>

        <OrbitControls
          enablePan={false}
          minDistance={3.5}
          maxDistance={10}
          minPolarAngle={Math.PI / 3}
          maxPolarAngle={Math.PI / 1.95}
        />
      </Canvas>

      {selectedItem && (
        <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 w-[92%] max-w-md bg-white/95 backdrop-blur-lg border border-neutral-200 rounded-2xl p-4 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[10px] font-semibold tracking-wider uppercase text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full">
                {selectedItem.sku}
              </span>
              <h2 className="text-base font-bold text-neutral-900 mt-1">
                {selectedItem.name}
              </h2>
              <p className="text-sm font-semibold text-neutral-700 mt-0.5">
                ₹{selectedItem.price}{" "}
                <span className="text-xs font-normal text-emerald-600 ml-1">
                  ({selectedItem.stock} in stock)
                </span>
              </p>
            </div>
            <button
              onClick={() => setSelectedItem(null)}
              className="p-1.5 rounded-full hover:bg-neutral-100 text-neutral-500"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <button
            onClick={() => handleWhatsAppOrder(selectedItem)}
            className="mt-3 w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition cursor-pointer"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Order on WhatsApp</span>
          </button>
        </div>
      )}

      <div className="absolute bottom-4 left-0 right-0 z-20 px-4">
        <div className="max-w-3xl mx-auto flex items-center gap-2 overflow-x-auto py-2 px-3 bg-white/90 backdrop-blur-md border border-neutral-200/80 rounded-full shadow-md">
          <button
            onClick={() => setSelectedItem(null)}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
              selectedItem === null
                ? "bg-neutral-900 text-white"
                : "text-neutral-600 hover:bg-neutral-100"
            }`}
          >
            Full Store View
          </button>
          {items.map((item) => (
            <button
              key={item.id}
              onClick={() => setSelectedItem(item)}
              className={`px-4 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                selectedItem?.id === item.id
                  ? "bg-amber-600 text-white"
                  : "text-neutral-700 hover:bg-neutral-100"
              }`}
            >
              {item.name}
            </button>
          ))}
        </div>
      </div>

      {showAdmin && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100">
              <div className="flex items-center gap-2">
                <Store className="w-5 h-5 text-amber-600" />
                <h2 className="font-bold text-neutral-900">
                  Boutique Stock & Dress Manager
                </h2>
              </div>
              <button
                onClick={() => setShowAdmin(false)}
                className="p-1.5 rounded-full hover:bg-neutral-100 text-neutral-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!isUnlocked ? (
              <form onSubmit={handlePinSubmit} className="p-6 space-y-4">
                <div className="flex items-center gap-2 text-sm text-neutral-600">
                  <Lock className="w-4 h-4 text-amber-600" />
                  <span>Enter Admin PIN to manage dresses & photos:</span>
                </div>
                <input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="Enter PIN (884825)"
                  className="w-full px-4 py-2.5 rounded-xl border border-neutral-300 text-sm focus:outline-none focus:border-amber-600"
                />
                {pinError && (
                  <p className="text-xs text-red-600">Incorrect PIN. Try again.</p>
                )}
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-xl bg-neutral-900 text-white text-sm font-semibold hover:bg-neutral-800"
                >
                  Unlock Manager
                </button>
              </form>
            ) : (
              <div className="p-5 overflow-y-auto space-y-6">
                <form
                  onSubmit={handleAddItem}
                  className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 space-y-3"
                >
                  <p className="text-xs font-bold uppercase tracking-wider text-neutral-700">
                    + Add New Dress
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      placeholder="Dress Name *"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      required
                      className="px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white"
                    />
                    <input
                      type="text"
                      placeholder="SKU (e.g. NWC-104)"
                      value={newSku}
                      onChange={(e) => setNewSku(e.target.value)}
                      className="px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white"
                    />
                    <input
                      type="number"
                      placeholder="Price (₹) *"
                      value={newPrice}
                      onChange={(e) => setNewPrice(e.target.value)}
                      required
                      className="px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white"
                    />
                    <input
                      type="number"
                      placeholder="Stock Count"
                      value={newStock}
                      onChange={(e) => setNewStock(e.target.value)}
                      className="px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <label
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg border border-dashed border-amber-500 bg-amber-50/60 text-amber-800 text-xs font-medium hover:bg-amber-50 ${
                        processing ? "opacity-60 cursor-wait" : "cursor-pointer"
                      }`}
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {processing
                          ? "Cleaning photo…"
                          : newImage
                          ? "Photo Ready ✓"
                          : "Upload Dress Photo"}
                      </span>
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        onChange={(e) => handleImageUpload(e)}
                        disabled={processing}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={processing}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-neutral-900 text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-60"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Dress
                    </button>
                  </div>
                </form>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold uppercase tracking-wider text-neutral-700">
                      Current Collection ({items.length})
                    </p>
                    <button
                      onClick={exportPDF}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                    >
                      <FileText className="w-3.5 h-3.5" /> Export PDF
                    </button>
                  </div>

                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between p-3 rounded-xl border border-neutral-200 bg-white gap-2"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-12 rounded-lg bg-neutral-100 border border-neutral-200 flex items-center justify-center overflow-hidden shrink-0">
                          {item.image ? (
                            <img
                              src={item.image}
                              alt={item.name}
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <ImageIcon className="w-4 h-4 text-neutral-400" />
                          )}
                        </div>
                        <div className="truncate">
                          <p className="text-xs font-bold text-neutral-900 truncate">
                            {item.name}
                          </p>
                          <p className="text-[11px] text-neutral-500">
                            {item.sku} • ₹{item.price} • {item.stock} Left
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <label
                          className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-100 hover:bg-amber-50 text-neutral-800 hover:text-amber-800 text-[11px] font-medium border border-neutral-200 ${
                            processing ? "opacity-60 cursor-wait" : "cursor-pointer"
                          }`}
                        >
                          {item.image ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span>Change Photo</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-3 h-3" />
                              <span>Add Photo</span>
                            </>
                          )}
                          <input
                            type="file"
                            accept="image/png,image/webp,image/jpeg"
                            onChange={(e) => handleImageUpload(e, item.id)}
                            disabled={processing}
                            className="hidden"
                          />
                        </label>
                        <button
                          onClick={() => handleDeleteItem(item.id)}
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
