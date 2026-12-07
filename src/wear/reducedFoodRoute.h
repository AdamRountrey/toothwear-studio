/* Bounded Euclidean tensile-axis funnel through a continuous cap corridor.
 * Adjacent finite cell-centre cap samples form straight WORLD-space boundary
 * segments. This continuous reconstruction is not the vertical wall geometry
 * of piecewise-constant voxel columns. Infinite caps impose no boundary.
 *
 * The tensile axis has zero thickness. Real thickness/compaction resistance
 * belong to local contact; tensile cross-section belongs to the bridge.
 * Residual thickness is diagnostic only, never a route/fracture criterion.
 * A success returns actual corners/endpoints only, at most b->count+1 points.
 * Contact codes: 2*k upper, 2*k+1 lower, -1 free endpoint.
 *
 * -1: nominal cap overlap unrepresentable by this undeformed routing chart;
 * -2: invalid input, unsupported corridor or bounded funnel failure;
 * -3: emitted world segment cannot be certified inside the corridor.
 * None authorizes damage, escape, or deletion of stored energy.
 */
static void foodRouteCellBounds(const Portal* p,const double* wear,double q,
        double angularMargin,double* lo,double* hi){
    const double w=p->directIndex<0?0:wear[(int)p->directIndex];
    *lo=p->lo+q-.5*w+angularMargin;*hi=p->hi+.5*w-angularMargin;
}
static double foodRouteCross(double ax,double ay,double bx,double by){return ax*by-ay*bx;}
static double foodRouteTurn(double ax,double ay,double bx,double by,double cx,double cy){
    return foodRouteCross(bx-ax,by-ay,cx-ax,cy-ay);
}
static int foodRouteOnSegment(double ax,double ay,double bx,double by,double px,double py){
    const double dx=bx-ax,dy=by-ay,pxa=px-ax,pya=py-ay,length2=dx*dx+dy*dy;
    if(length2<1e-24)return pxa*pxa+pya*pya<=1e-16;
    if(__builtin_fabs(foodRouteCross(dx,dy,pxa,pya))>1e-8*max(1,__builtin_sqrt(length2)))return 0;
    const double along=pxa*dx+pya*dy;
    return along>=-1e-8&&along<=length2+1e-8;
}
static int foodRouteProperCross(double ax,double ay,double bx,double by,double cx,double cy,double dx,double dy){
    const double a=foodRouteTurn(ax,ay,bx,by,cx,cy),b=foodRouteTurn(ax,ay,bx,by,dx,dy);
    const double c=foodRouteTurn(cx,cy,dx,dy,ax,ay),d=foodRouteTurn(cx,cy,dx,dy,bx,by);
    return ((a>1e-9&&b<-1e-9)||(a<-1e-9&&b>1e-9))&&
           ((c>1e-9&&d<-1e-9)||(c<-1e-9&&d>1e-9));
}
static int foodRouteInside(const double* x,const double* y,int n,double px,double py){
    int inside=0;
    for(int i=0,j=n-1;i<n;j=i++){
        if(foodRouteOnSegment(x[j],y[j],x[i],y[i],px,py))return 1;
        if((y[i]>py)!=(y[j]>py)){
            const double cross=x[i]+(py-y[i])*(x[j]-x[i])/(y[j]-y[i]);
            if(cross>px)inside=!inside;
        }
    }
    return inside;
}
typedef struct {double ax,ay,bx,by,maxRadius;} FoodRouteEdge;
static int foodRouteSimple(const double* lx,const double* ly,const double* ux,const double* uy,
        const int* hasL,const int* hasU,const double* radius,int n,
        double firstX,double firstY,double lastX,double lastY){
    FoodRouteEdge edges[2*n];int count=0;
    for(int i=0;i<n-1;i++)for(int side=0;side<2;side++){
        const int* present=side?hasU:hasL;const double* x=side?ux:lx;const double* y=side?uy:ly;
        if(!present[i]||!present[i+1])continue;
        const double dx=x[i+1]-x[i],dy=y[i+1]-y[i],length2=dx*dx+dy*dy;
        if(!(length2>0))return 0;
        const double t=clamp(-(x[i]*dx+y[i]*dy)/length2,0,1);
        const double nearX=x[i]+t*dx,nearY=y[i]+t*dy;
        const double minRadius=__builtin_sqrt(nearX*nearX+nearY*nearY);
        /* Prior edge outer radii are sorted. Ordinary outward edges only need
         * neighboring checks; a steep chord that dips inward checks the finite
         * earlier range it could actually intersect. Worst case remains O(n²). */
        for(int j=count-1;j>=0&&edges[j].maxRadius>=minRadius-1e-9;j--){
            const FoodRouteEdge e=edges[j];
            if(foodRouteProperCross(x[i],y[i],x[i+1],y[i+1],e.ax,e.ay,e.bx,e.by))return 0;
        }
        edges[count++]=(FoodRouteEdge){x[i],y[i],x[i+1],y[i+1],radius[i+1]};
    }
    /* Close each finite end through its actual feed endpoint. A free feed lies
     * on the radius arc, generally outside the straight L-U portal chord; the
     * endpoint fan belongs to the represented domain. These closure segments
     * are bookkeeping boundaries, not additional tooth contact surfaces. */
    FoodRouteEdge ends[4];int endCount=0;
    for(int end=0;end<2;end++){
        const int i=end?n-1:0;
        if(!hasL[i]||!hasU[i])continue;
        const double ex=end?lastX:firstX,ey=end?lastY:firstY;
        const FoodRouteEdge fan[2]={{lx[i],ly[i],ex,ey,0},{ex,ey,ux[i],uy[i],0}};
        for(int side=0;side<2;side++){
            const FoodRouteEdge f=fan[side];
            for(int j=0;j<count;j++){
                const FoodRouteEdge e=edges[j];
                if(foodRouteProperCross(f.ax,f.ay,f.bx,f.by,e.ax,e.ay,e.bx,e.by))return 0;
            }
            for(int j=0;j<endCount;j++){
                const FoodRouteEdge e=ends[j];
                if(foodRouteProperCross(f.ax,f.ay,f.bx,f.by,e.ax,e.ay,e.bx,e.by))return 0;
            }
            ends[endCount++]=f;
        }
    }
    return 1;
}

static int routedBridgePath(const Bridge* b,const Portal* portals,const double* wear,double q,
        double refR,double opening,double spacing,double floor,
        double* xy,double* velocity,int* contacts,int* compressed){
    const int n=(int)b->count;
    *compressed=0;
    if(n<2||!(refR>0))return -2;
    (void)spacing;
    const Portal* cells=portals+(int)b->path;
    double radius[n],lo[n],hi[n],lx[n],ly[n],ux[n],uy[n];
    int hasL[n],hasU[n],closed=1;
    double minAngle=__builtin_inf(),maxAngle=-__builtin_inf();
    for(int i=0;i<n;i++){
        radius[i]=cells[i].radius;
        if(!(radius[i]>0)||(i>0&&!(radius[i]>radius[i-1])))return -2;
        foodRouteCellBounds(cells+i,wear,q,0,lo+i,hi+i);
        if(__builtin_isnan(lo[i])||__builtin_isnan(hi[i])||lo[i]>hi[i])return lo[i]>hi[i]?-1:-2;
        if(hi[i]-lo[i]<floor*b->thickness*refR/radius[i])(*compressed)++;
        hasL[i]=__builtin_isfinite(lo[i]);hasU[i]=__builtin_isfinite(hi[i]);
        if(!hasL[i]||!hasU[i])closed=0;
        if(hasL[i]){
            const double angle=(lo[i]-opening)/refR;
            lx[i]=radius[i]*cos(angle);ly[i]=radius[i]*sin(angle);
            minAngle=min(minAngle,angle);maxAngle=max(maxAngle,angle);
        }
        if(hasU[i]){
            const double angle=(hi[i]-opening)/refR;
            ux[i]=radius[i]*cos(angle);uy[i]=radius[i]*sin(angle);
            minAngle=min(minAngle,angle);maxAngle=max(maxAngle,angle);
        }
    }
    const double first=clamp(cells[0].reference,lo[0],hi[0]);
    const double last=clamp(cells[n-1].reference,lo[n-1],hi[n-1]);
    if(!__builtin_isfinite(first)||!__builtin_isfinite(last))return -2;
    const double firstAngle=(first-opening)/refR,lastAngle=(last-opening)/refR;
    minAngle=min(minAngle,min(firstAngle,lastAngle));maxAngle=max(maxAngle,max(firstAngle,lastAngle));
    if(maxAngle-minAngle>=3.141592653589793)return -2;
    const double firstX=radius[0]*cos(firstAngle),firstY=radius[0]*sin(firstAngle);
    const double lastX=radius[n-1]*cos(lastAngle),lastY=radius[n-1]*sin(lastAngle);
    if(!foodRouteSimple(lx,ly,ux,uy,hasL,hasU,radius,n,firstX,firstY,lastX,lastY))return -2;
    const int firstContact=first==lo[0]?1:first==hi[0]?0:-1;
    const int lastContact=last==lo[n-1]?2*(n-1)+1:last==hi[n-1]?2*(n-1):-1;
    xy[0]=firstX;xy[1]=firstY;contacts[0]=firstContact;
    velocity[0]=firstContact>=0&&(firstContact&1)?-firstY/refR:0;
    velocity[1]=firstContact>=0&&(firstContact&1)?firstX/refR:0;
    int out=1,apex=0,index=1,lowIndex=-1,highIndex=-1;
    double ax=firstX,ay=firstY,lowX=0,lowY=0,highX=0,highY=0;
    unsigned long long visits=0,maxVisits=(unsigned long long)n*(unsigned long long)n;
    while(index<n){
        if(++visits>maxVisits)return -2;
        const int end=index==n-1,lowerExists=end||hasL[index],upperExists=end||hasU[index];
        const double lowerX=end?lastX:lx[index],lowerY=end?lastY:ly[index];
        const double upperX=end?lastX:ux[index],upperY=end?lastY:uy[index];
        int corner=-1,side=-1;double cx=0,cy=0;
        if(lowerExists&&highIndex>=0&&foodRouteTurn(ax,ay,highX,highY,lowerX,lowerY)>1e-10){
            corner=highIndex;side=0;cx=highX;cy=highY;
        }else if(upperExists&&lowIndex>=0&&foodRouteTurn(ax,ay,lowX,lowY,upperX,upperY)<-1e-10){
            corner=lowIndex;side=1;cx=lowX;cy=lowY;
        }
        if(corner>=0){
            if(corner<=apex||out>=n)return -2;
            xy[2*out]=cx;xy[2*out+1]=cy;contacts[out]=2*corner+side;
            velocity[2*out]=side?-cy/refR:0;velocity[2*out+1]=side?cx/refR:0;
            out++;apex=corner;ax=cx;ay=cy;index=apex+1;lowIndex=highIndex=-1;
            continue;
        }
        if(lowerExists&&(lowIndex<0||foodRouteTurn(ax,ay,lowX,lowY,lowerX,lowerY)>=0)){
            lowX=lowerX;lowY=lowerY;lowIndex=index;
        }
        if(upperExists&&(highIndex<0||foodRouteTurn(ax,ay,highX,highY,upperX,upperY)<=0)){
            highX=upperX;highY=upperY;highIndex=index;
        }
        index++;
    }
    xy[2*out]=lastX;xy[2*out+1]=lastY;contacts[out]=lastContact;
    velocity[2*out]=lastContact>=0&&(lastContact&1)?-lastY/refR:0;
    velocity[2*out+1]=lastContact>=0&&(lastContact&1)?lastX/refR:0;
    out++;
    /* The boundary is a world polygon, not an annular height field: a straight
     * portal chord can dip below its endpoint radius. Check actual boundary
     * intersections and all intervals separated by vertex touches. A midpoint
     * inside each such interval is an exact topological test, not sparse path
     * sampling, because no boundary can be crossed between those events.
     * Missing cap segments impose no boundary; do not close free gaps with a
     * fictitious obstacle. Finite segments are still checked for crossings. */
    const int polygonCount=2*n+2;
    double polygonX[polygonCount],polygonY[polygonCount];
    if(closed)for(int i=0;i<n;i++){
        polygonX[i]=lx[i];polygonY[i]=ly[i];
        polygonX[2*n-i]=ux[i];polygonY[2*n-i]=uy[i];
    }
    if(closed){
        polygonX[n]=lastX;polygonY[n]=lastY;
        polygonX[2*n+1]=firstX;polygonY[2*n+1]=firstY;
    }
    for(int p=1;p<out;p++){
        const double ax0=xy[2*p-2],ay0=xy[2*p-1],bx0=xy[2*p],by0=xy[2*p+1];
        const double dx=bx0-ax0,dy=by0-ay0,length2=dx*dx+dy*dy;
        if(!(length2>0))return -2;
        double events[2*n+2];int eventCount=2;events[0]=0;events[1]=1;
        for(int i=0;i<n;i++){
            for(int side=0;side<2;side++){
                const int* present=side?hasU:hasL;const double* xx=side?ux:lx;const double* yy=side?uy:ly;
                if(!present[i])continue;
                if(foodRouteOnSegment(ax0,ay0,bx0,by0,xx[i],yy[i]))
                    events[eventCount++]=clamp(((xx[i]-ax0)*dx+(yy[i]-ay0)*dy)/length2,0,1);
                if(i<n-1&&present[i+1]&&foodRouteProperCross(ax0,ay0,bx0,by0,xx[i],yy[i],xx[i+1],yy[i+1]))return -3;
            }
        }
        if(closed){
            /* Include the endpoint-fan closures in the crossing test too. */
            for(int end=0;end<2;end++){
                const int at=end?2*n+1:n;
                const int before=at-1,after=(at+1)%polygonCount;
                if(foodRouteProperCross(ax0,ay0,bx0,by0,polygonX[before],polygonY[before],polygonX[at],polygonY[at])||
                   foodRouteProperCross(ax0,ay0,bx0,by0,polygonX[at],polygonY[at],polygonX[after],polygonY[after]))return -3;
            }
            for(int i=1;i<eventCount;i++){
                const double value=events[i];int j=i;
                while(j>0&&events[j-1]>value){events[j]=events[j-1];j--;}
                events[j]=value;
            }
            for(int i=1;i<eventCount;i++){
                if(events[i]-events[i-1]<1e-12)continue;
                const double t=.5*(events[i]+events[i-1]);
                if(!foodRouteInside(polygonX,polygonY,polygonCount,ax0+t*dx,ay0+t*dy))return -3;
            }
        }
    }
    return out;
}
