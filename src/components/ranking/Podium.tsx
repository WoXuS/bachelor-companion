'use client'

import Image from 'next/image'
import {Button} from '@/components/ui/button'
import {Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger} from '@/components/ui/dialog'
import {Input} from '@/components/ui/input'
import {useState} from 'react'
import {Receipt} from 'lucide-react';
import {ParticipantDto} from "@/types/participant";
import VirtualEggButton from "@/components/easter-egg/VirtualEggButton";


export function Podium({top3, onSubmitAction, isAdmin}: {
    top3: ParticipantDto[]
    onSubmitAction: (payload: { id: string; amount: number; reason: string }) => Promise<unknown>
    isAdmin: boolean
}) {
    const [first, second, third] = [top3[0], top3[1], top3[2]].filter(Boolean)

    return (
        <div className="w-full">
            <div className="flex items-end justify-center gap-2">
                {second && <PodiumColumn place={2} p={second} onSubmitAction={onSubmitAction} heightClass="mb-2"
                                         isAdmin={isAdmin}/>}
                {first && <PodiumColumn place={1} p={first} onSubmitAction={onSubmitAction} heightClass="mb-5"
                                        isAdmin={isAdmin}/>}
                {third && <PodiumColumn place={3} p={third} onSubmitAction={onSubmitAction} isAdmin={isAdmin}/>}
            </div>

        </div>
    )
}

function PodiumColumn({
                          place,
                          p,
                          onSubmitAction,
                          heightClass,
                          isAdmin
                      }: {
    place: 1 | 2 | 3
    p: ParticipantDto
    onSubmitAction: (payload: { id: string; amount: number; reason: string }) => Promise<unknown>
    heightClass?: string
    isAdmin: boolean
}) {
    const podiumImg =
        place === 1
            ? 'bg-[url(/images/podium/1st.png)]'
            : place === 2
                ? 'bg-[url(/images/podium/2nd.png)]'
                : 'bg-[url(/images/podium/3rd.png)]'

    return (
        <div className="flex flex-col items-center flex-1">
            <div className="relative max-w-[150px]">
                <Image
                    src={p.avatarUrl ?? '/images/participants/default.png'}
                    alt={p.name}
                    width={512}
                    height={512}
                    className="w-full"
                />
                <Image
                    src={place === 1 ? '/images/podium/1st-medal.png' : place === 2 ? '/images/podium/2nd-medal.png' : '/images/podium/3rd-medal.png'}
                    alt={p.name}
                    width={100}
                    height={124}
                    className="absolute bottom-0 right-1 max-w-[25px]" aria-hidden="true"
                />
                {place === 1 &&
                    <VirtualEggButton placementKey="ranking-first"
                                      className="absolute right-[30%] top-[70%] transform-[translate(-50%,-50%)] z-20 opacity-35"/>
                }
                {p.buffs?.map(buff => (
                    buff.type === "DOUBLE_POINTS" && buff.remainingMatches > 0 &&
                    <span key={buff.id}
                          className="absolute bottom-0 transform-[translate(-50%) rounded-full border border-emerald-500/40 bg-emerald-500/60 px-1.5 text-[10px] font-semibold text-emerald-300">
                                        2x ({buff.remainingMatches})
                    </span>
                ))}
            </div>

            <div
                className={`relative ${heightClass} h-[clamp(92px,22vw,128px)] max-w-50 w-full rounded-xl ${podiumImg} bg-top bg-contain bg-no-repeat flex flex-col items-center p-3 pt-4 sm:pt-5`}
            >
                <div className="flex flex-col gap-2 items-center sm:w-[50%] w-[65%]">
                    <h3 className="text-md sm:text-xl font-bold whitespace-nowrap">{p.name}</h3>
                    <div
                        className="bg-primary-foreground/70 font-bold rounded-md px-4 text-md sm:text-xl flex items-center justify-center gap-[3px]">
                        <Receipt size="16"/>
                        {p.balance}
                    </div>
                </div>
                {isAdmin && (
                    <div className="absolute right-[50%] transform-[translateX(50%)] -bottom-3">
                        <AddPointsDialog participantId={p.id} onSubmitAction={onSubmitAction}/>
                    </div>)
                }
            </div>
        </div>
    )
}

function AddPointsDialog({
                             participantId,
                             onSubmitAction,
                         }: {
    participantId: string
    onSubmitAction: (payload: { id: string; amount: number; reason: string }) => Promise<unknown>
}) {
    const [amount, setAmount] = useState(1)
    const [reason, setReason] = useState('')
    const [open, setOpen] = useState(false)
    const [busy, setBusy] = useState(false)

    const submit = () => {
        setBusy(true)
        onSubmitAction({id: participantId, amount, reason: reason || 'Brak powodu'})
            .then(() => setOpen(false), () => {})
            .finally(() => setBusy(false))
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
            <DialogTrigger asChild>
                <Button size="sm" variant="admin" className="admin-control">+</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Dodaj / odejmij punkty</DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <Input
                        type="number"
                        value={amount}
                        onChange={(e) => setAmount(Number(e.target.value))}
                        placeholder="Ilość punktów"
                    />
                    <div className="flex gap-2">
                        <Button type="button" onClick={() => setAmount((a) => a + 1)}>+1</Button>
                        <Button type="button" onClick={() => setAmount((a) => a - 1)}>-1</Button>
                    </div>
                    <Input
                        type="text"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Powód"
                    />
                    <Button onClick={submit} loading={busy}>
                        {busy ? 'Dodawanie…' : 'Dodaj'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
