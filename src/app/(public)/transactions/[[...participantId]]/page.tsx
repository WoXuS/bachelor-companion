import TransactionsClient from "@/components/transactions/TransactionsClient";
export const dynamicParams = true
export default async function Page({
                                       params,
                                       searchParams,
                                   }: {
    params: Promise<{ participantId?: string[] }>
    searchParams: Promise<{ order?: 'asc' | 'desc' }>
}) {
    const {participantId} = await params
    const {order} = await searchParams
    return (
        <TransactionsClient
            participantId={participantId?.[0]}
            initialOrder={order}
        />
    )
}
