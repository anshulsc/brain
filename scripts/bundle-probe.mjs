import {build} from 'esbuild';
import {gzipSync} from 'node:zlib';
const cases = {
  'react + react-dom':        `import {createRoot} from 'react-dom/client'; import {createElement} from 'react'; console.log(createRoot, createElement)`,
  'react-router-dom (hash)':  `import {createHashRouter,RouterProvider} from 'react-router-dom'; console.log(createHashRouter,RouterProvider)`,
  'firebase/app+auth+store':  `import {initializeApp} from 'firebase/app'; import {getAuth,GoogleAuthProvider,signInWithPopup} from 'firebase/auth'; import {initializeFirestore,collection,query,where,orderBy,onSnapshot,setDoc,doc,writeBatch,persistentLocalCache} from 'firebase/firestore'; console.log(initializeApp,getAuth,GoogleAuthProvider,signInWithPopup,initializeFirestore,collection,query,where,orderBy,onSnapshot,setDoc,doc,writeBatch,persistentLocalCache)`,
  'firebase/firestore only':  `import {initializeFirestore,collection,onSnapshot,setDoc,doc} from 'firebase/firestore'; console.log(initializeFirestore,collection,onSnapshot,setDoc,doc)`,
  '@tanstack/react-query':    `import {QueryClient,QueryClientProvider,useQuery} from '@tanstack/react-query'; console.log(QueryClient,QueryClientProvider,useQuery)`,
  'tanstack table v9':        `import {createTableHook,coreFeatures,columnFilteringFeature,rowSortingFeature,columnVisibilityFeature,rowSelectionFeature,createCoreRowModel,createSortedRowModel,createFilteredRowModel,FlexRender} from '@tanstack/react-table'; console.log(createTableHook,coreFeatures,columnFilteringFeature,rowSortingFeature,columnVisibilityFeature,rowSelectionFeature,createCoreRowModel,createSortedRowModel,createFilteredRowModel,FlexRender)`,
  'tanstack table v8':        `import {useReactTable,getCoreRowModel,getSortedRowModel,getFilteredRowModel,flexRender} from '@tanstack/react-table-v8'; console.log(useReactTable,getCoreRowModel,getSortedRowModel,getFilteredRowModel,flexRender)`,
  'react-force-graph-2d':     `import G from 'react-force-graph-2d'; console.log(G)`,
  'recharts (line+area+bar)': `import {LineChart,Line,AreaChart,Area,BarChart,Bar,XAxis,YAxis,Tooltip,ResponsiveContainer} from 'recharts'; console.log(LineChart,Line,AreaChart,Area,BarChart,Bar,XAxis,YAxis,Tooltip,ResponsiveContainer)`,
  'zustand':                  `import {create} from 'zustand'; console.log(create)`,
  'zod':                      `import {z} from 'zod'; console.log(z.object({a:z.string()}))`,
  'date-fns (12 fns)':        `import {format,parseISO,startOfWeek,endOfWeek,eachDayOfInterval,differenceInDays,addDays,subDays,startOfMonth,endOfMonth,isSameDay,formatDistanceToNow} from 'date-fns'; console.log(format,parseISO,startOfWeek,endOfWeek,eachDayOfInterval,differenceInDays,addDays,subDays,startOfMonth,endOfMonth,isSameDay,formatDistanceToNow)`,
  'fuse.js':                  `import Fuse from 'fuse.js'; console.log(Fuse)`,
  'lucide-react (25 icons)':  `import {Search,Plus,X,Check,ChevronRight,ChevronDown,Settings,Calendar,Book,Film,Target,Lightbulb,User,FileText,Link2,Trash2,Archive,Pin,Filter,ArrowUpDown,Home,Network,Table2,Clock,BarChart3} from 'lucide-react'; console.log(Search,Plus,X,Check,ChevronRight,ChevronDown,Settings,Calendar,Book,Film,Target,Lightbulb,User,FileText,Link2,Trash2,Archive,Pin,Filter,ArrowUpDown,Home,Network,Table2,Clock,BarChart3)`,
  'nanoid':                   `import {nanoid} from 'nanoid'; console.log(nanoid)`,
};
const rows = [];
for (const [name, src] of Object.entries(cases)) {
  const r = await build({stdin:{contents:src,resolveDir:process.cwd(),loader:'js'},bundle:true,minify:true,format:'esm',write:false,platform:'browser',define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'});
  const raw = r.outputFiles[0].contents;
  rows.push([name, (raw.length/1024).toFixed(1), (gzipSync(raw).length/1024).toFixed(1)]);
}
console.log('package'.padEnd(28), 'min KB'.padStart(8), 'gz KB'.padStart(8));
for (const [n,m,g] of rows) console.log(n.padEnd(28), m.padStart(8), g.padStart(8));

// Reproduce the ADR 0001 numbers:
//   mkdir -p /tmp/probe && cd /tmp/probe && npm init -y
//   npm i esbuild react react-dom firebase recharts react-force-graph-2d \
//         @tanstack/react-query @tanstack/react-table react-router-dom zustand \
//         zod date-fns fuse.js lucide-react nanoid
//   node <path-to>/bundle-probe.mjs
