import { NextResponse } from 'next/server';
import { randomEntry } from '@/lib/box';
export const runtime='nodejs';
export async function GET(){try{const entry=await randomEntry();return NextResponse.json({entry});}catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Could not draw a photo.'},{status:500});}}
